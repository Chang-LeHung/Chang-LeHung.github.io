## 问题背景与核心风险：32 位 UIN 截断引发串号

:::: cols ratio=11:9
::: col align=center image_width=100%
![UIN 截断风险示意图](uinmc/uin_transfer_risk.png)
:::
::: col
**为什么必须升级？**

微信早期用 uint32_t 存储用户唯一标识 UIN；随着用户与公众号持续增长，有限的 $2^{32}$ 标识空间已逼近上限。

**截断如何引发资损？**

UIN 散落在接口、结构体、局部变量与存储链路中。若仅升级部分节点，就会出现 **64 bit source → 32 bit node** 的隐式截断——A 给 B 转账，高位被截断后映射为错误账户 C，导致资金错付。
:::
::::

::: important 核心问题
如何识别海量存量 C++ 代码中所有承载 UIN 语义的程序元素，并在编译阶段强制其一致升级为 64 位？
:::

Note:
一页讲清“我们遇到的问题是什么”：左图直观展示 64→32 位截断导致 A 转账给 B 却落到 C 的资损风险，右栏交代 2^32 空间见顶的背景，底部用一句话引出核心问题。

---

## Proto 方案：用 wxuin_t 与注解升级接口契约

:::: cols ratio=1:1
::: col
```protobuf title="Proto 注解"
message PayRequest {
  optional uint64 payer_uin = 1
    [(WxUin64Type) = "wxuin_t"];
}
service PayService {
  option (UinType) = "wxuin_t";
}
```

```cpp title="AutoGen 生成的 C++ 接口"
class PayRequest {
 public:
  wxuin_t payer_uin() const;
  void set_payer_uin(wxuin_t value);
};
```
:::
::: col
**为什么不直接换 uint64_t？**

裸整型之间仍允许静默隐式窄化；引入领域类型 **wxuin_t**（64 位存储 + 独立类型身份），配合 Proto 注解实现：**线路兼容 uint64，C++ 入口强类型化**。

| 级别 | 交互类型 | 策略 |
| --- | --- | --- |
| **SAFE** | wxuin_t ↔ wxuin_t | 直接传递 |
| **GUARDED** | wxuin_t ↔ uint64_t | 显式构造，告警 |
| **REJECTED** | wxuin_t ↔ 32 位/有符号整型 | 编译期报错 |
:::
::::

::: tip Proto 解决到哪一步？
Wire 保持 uint64 协议兼容，AutoGen 把所有 Getter / Setter 与 RPC 接口统一升级为 wxuin_t，将旧的 32 位调用暴露在编译期门口。
:::

Note:
这一页回答“我们是如何通过 Proto 解决的”：左栏展示 Proto 注解如何改变 AutoGen 生成的 C++ 签名，右栏解释为什么要引入 wxuin_t 领域类型而不是裸 uint64_t，底部点出 Proto 带来的收益边界，自然过渡到下一页“为什么还需要静态分析工具”。

---

## 为什么还需要静态分析？契约升级引爆调用链

:::: cols ratio=1:1
::: col align=center image_width=100%
![服务端契约升级与调用方传播](uinmc/proto_contract_propagation_handwritten.png)
:::
::: col
**Proto 只能卡住“入口”，解决不了业务内部**

- **隐式窄化藏在深层调用链**：上游接口升级后，业务内部仍充斥 uint32_t 局部变量、结构体字段与 vector\<uint32_t\> 模板容器
- **跨头文件与多编译单元耦合**：共享 .h 牵连数十个 .cpp，单文件视角极易漏改
- **存量规模庞大、人工改不动**：必须用编译器级工具自动**查出全部违规（uinmc）**并**沿数据流整条链自动改写（uinmf）**
:::
::::

::: note 核心破局点
服务端 Proto 升级将类型约束传递给调用方，**Uinmc 接力在调用方内部做跨文件污点追踪与自动重写**。
:::

Note:
这一页是整场汇报的转折点，回答“为什么有了 Proto 注解还必须做静态分析工具”：Proto 只解决了服务间契约入口，调用方内部海量深层变量、模板容器和跨头文件传播，必须由 Clang/LLVM 静态分析与自动重写接力完成。

---

## 直观效果：uinmc 定位违规与 uinmf 自动改写

:::: cols ratio=1:1
::: col
**改写前（worker.cpp）**

```cpp
void transfer(uint32_t local_uin) {
  std::vector<uint32_t> recipients{local_uin};
  for (uint32_t uin : recipients)
    send(uin);
}

void handle(const PayRequest& req) {
  uint32_t payer = req.payer_uin();
  transfer(payer);
}
```

```text
$ uinmc -c src/worker.cpp -p build/
worker.cpp:1:24: error [R15] 'local_uin' is uint32_t
worker.cpp:8:12: error [R3]  cannot convert wxuin_t
```
:::
::: col
**改写后（uinmf fmt -c src/worker.cpp -r）**

```cpp
void transfer(wxuin_t local_uin) {   // T3 参数
  std::vector<wxuin_t> recipients{local_uin}; // T5
  for (wxuin_t uin : recipients)     // T1 局部变量
    send(uin);
}

void handle(const PayRequest& req) {
  wxuin_t payer = req.payer_uin();   // T1 局部变量
  transfer(payer);
}
```

```text
$ uinmc -c src/worker.cpp -p build/
Checked 1 file, no issues found
(Applied: T1 vars / T3 params / T5 template args)
```
:::
::::

::: tip 可见效果
返回值产生的 wxuin_t 污点沿赋值、函数参数、容器模板实参与循环变量同步传播改写，复检零诊断。
:::

Note:
进入“我们如何做的”之前，先用 10 行左右对称的真实对比代码让面试官直观看到工具跑起来的效果：查得准（R15 命名 + R3 窄化），改得全（T1/T3/T5 同步重写且保留语法格式）。

---

## 总体架构：共享污点闭包驱动检查与自动修复

:::: cols ratio=3:1
::: col align=center image_width=100%
![UINMC 总体架构与不动点闭环](uinmc/uinmc_architecture_fixedpoint-handwritten-v1.png)
:::
::: col
**输入与前端**

C++ / Proto / compile_commands 经 Clang AST / CFG / SourceManager 解析。

**共享污点闭包**

以 wxuin_t 为源构建数据流图，普通变量无边隔离，同时驱动诊断与重写。

**全局不动点**

多进程 + HTTP / AST 缓存，跨 TU 迭代收敛后一次性落盘。
:::
::::

Note:
左图右文对称展示完整架构：前端 Clang 解析 → Analysis Core 构建共享污点闭包图 → 右侧分别输出 uinmc 诊断（R1–R17）和 uinmf 重写（T1–T8 / C1），外层通过不动点循环与多级缓存支撑大型仓库。按向下箭头可查看 R1–R17 / T1–T8 规则速查表。

--

## 附页：检查规则（R1–R17）与重写规则（T1–T8 / C1）速查

:::: cols ratio=1:1
::: col
| 检查规则 | 覆盖场景 |
| --- | --- |
| **R1–R6** | 构造、用户定义转换、显式强转 |
| **R7–R8** | 函数参数与返回值隐式转换 |
| **R9–R13** | 二元算术、比较与直接初始化 |
| **R15** | 命名命中 UIN 模式但为裸整型 |
| **R16–R17** | 间接传播整型与容器模板实参 |
:::
::: col
| 重写规则 | 改写对象（保留 const / * / &） |
| --- | --- |
| **T1 / T2** | 局部/全局变量、结构体成员字段 |
| **T3 / T4** | 函数形参、函数返回值 |
| **T5–T8** | 容器模板实参（如 vector\<uint32_t\>） |
| **C1** | 调用点适配（printf / to_string / 取模） |
:::
::::

---

## 核心算法：单 TU 交互图构建与 BFS 污点传播

:::: cols ratio=12:9
::: col
```algo title="Intra-TU Taint Propagation and Rewriting" label=alg:tu-taint
\REQUIRE Translation unit AST $T$, initial seed set $S_0$
\ENSURE Rewrite sets $R$ (T1–T8, C1), local taint DB $D$
\STATE $G \gets (V = \emptyset,\; E = \emptyset)$
\FOR{each match $m \in \text{ASTMatchers}(T)$}
  \STATE $u \gets$ nodeFor$(m.$lhs$)$
  \STATE $v \gets$ nodeFor$(m.$rhs$)$
  \STATE $E \gets E \cup (u, v)$
\ENDFOR
\STATE $Q \gets S_0,\; S \gets S_0$
\WHILE{$Q \neq \emptyset$}
  \STATE $x \gets$ Pop$(Q)$
  \FOR{each $y \in N_G(x) \setminus S$}
    \IF{$\neg \text{Blocked}(y)$}
      \STATE $S \gets S \cup y$
      \STATE Push$(Q, y)$
    \ENDIF
  \ENDFOR
\ENDWHILE
\STATE $R \gets$ Classify$(S)$, $D \gets$ ExportDB$(R)$
\STATE ApplyRewrites$(R)$
```
:::
::: col
**四个关键 AST 设计（防误污染）**

1. **统一透明剥离 nodeFor()**
   穿透隐式转换、括号、一元运算与单参构造，直达底层变量或字段节点，避免边断裂。
2. **选择性声明规范化**
   VarDecl 合并跨文件声明；**FunctionDecl 刻意不合并**，杜绝「函数体变量 → 规范形参 → 不同调用点实参」的假路径污染。
3. **外部库调用隔离与阻断**
   每个外部库调用分配独立 Synth 节点，并配合 --block-func-regex 阻断通用函数误扩散。
4. **TypeLoc 精确重写**
   按 Token 区间替换底层整型，原样保留 const、指针、引用与模板结构。
:::
::::

Note:
单编译单元核心算法：左栏英文伪代码展示构图 → Worklist BFS → 分类重写三阶段；右栏四条关键工程设计直接对应真实踩坑点。

---

## 核心算法：跨 TU 不动点迭代与收敛证明

:::: cols ratio=12:9
::: col
```algo title="Cross-TU Fixed-Point Analysis with AST Cache" label=alg:fixpoint
\REQUIRE Module source files $F$, AST cache directory $C$
\ENSURE Global taint closure $S^*$, rewritten .taint.cpp / .h files
\STATE $S_0 \gets \emptyset,\; k \gets 1$
\WHILE{true}
  \IF{$k = 1$}
    \STATE Parse $F$ in parallel (--no-rewrite); dump .taint.db and save ASTs to $C$
  \ELSE
    \STATE Load cached ASTs from $C$ in parallel with --seed-db $S_0$
  \ENDIF
  \STATE $S_1 \gets$ UnionDB$(F)$ keyed by (real_path, line, col, kind)
  \IF{$S_1 = S_0$}
    \BREAK
  \ENDIF
  \STATE $S_0 \gets S_1,\; k \gets k + 1$
\ENDWHILE
\STATE Run Final Write in parallel with header-lock to emit .taint.cpp / .h
```
:::
::: col
**有限格收敛与系统工程优化**

1. **单调算子与最小不动点**
   有限声明格 $L = (2^{\mathcal D}, \subseteq)$ 上，$F(S) = S \cup \bigcup_{tu} A_{tu}(S)$ 单调递增，必在有限步收敛至**最小不动点 $S^*$**。
2. **共享头文件作为跨 TU 汇合点**
   用四元组 (real_path, line, col, kind) 唯一标识声明，消除重载、匿名结构与软链歧义。
3. **AST 磁盘缓存加速**
   Phase 2+ 直接加载序列化 AST，跳过 C++ 头文件预处理与模板解析，仅重跑图传播。
4. **并发与缓存一致性**
   收敛后一次性落盘 + HeaderLock 防头文件竞态；持久化缓存按模块 All-or-Nothing 校验。
:::
::::

Note:
跨编译单元核心算法：回答“怎么跨头文件传播”以及“为什么能收敛且跑得快”。左栏英文伪代码，右栏对应有限格单调性证明、四元组唯一键、AST 磁盘缓存与并发锁四条硬核工程性质。

---

## Harness Engineering：AI 可验证闭环修复

:::: cols ratio=13:8
::: col align=center image_width=100%
![AI 代码修复 Harness 流程图](uinmc/harness_loop_handwritten.png)
:::
::: col
**Knowledge · 领域知识**
通过 fix-uin Skill 注入 64 位生成规则与典型迁移模式。

**Tools · 确定性接口**
uinc 静态诊断、uinmf 自动重写、真实构建与 diff 对比。

**Guardrails · 验收门禁**
以真实编译 + uinc 零报错为停止条件，连续失败即终止。
:::
::::

::: tip 落地与认可
发起人 & 作者 · 获 **支付之星 / AI Coding 之星** · 已广泛落地 WXG 及微信多部门，成为 64 位 UIN 存量升级核心工具链。
:::

Note:
最后升华到 Harness Engineering = 工具 + Skill + 反馈 + 验收：确定性编译器工具承担 80%+ 机械迁移并提供 Ground Truth，AI Agent 在编译门禁护航下收口长尾边界，开发者聚焦 Diff Review；最后亮出落地成果，邀请面试官深入交流。
