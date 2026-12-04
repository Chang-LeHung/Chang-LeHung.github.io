## 1. 问题背景：32 位 UIN 无法支撑持续增长的标识空间

::: note 历史设计
微信早期使用 uint32_t 表示用户唯一标识 UIN。随着用户与公众号等主体持续增加，有限的 $2^{32}$ 标识空间逐渐成为系统演进约束。
:::

- UIN 广泛存在于服务接口、结构体、业务变量与存储链路中，且历史命名与类型表达并不统一
- 仅升级部分节点会形成 **64 bit source → 32 bit node** 的截断路径，进而导致标识碰撞、用户关联错误或请求路由错误

::: important 问题定义
如何识别所有承载 UIN 语义的程序元素，并在编译阶段强制其一致升级为 64 位？
:::

Note:
严格按背景 → 痛点 → 问题定义开场：32 位 uint32_t 空间见顶，而 UIN 散落在接口、结构体、变量和存储链路中，局部升级会产生 64→32 位截断路径。核心问题是：如何识别所有承载 UIN 语义的程序元素，并在编译阶段强制一致升级为 64 位？

---

## 2. 核心风险：UIN 截断可能改变交易接收者

:::: cols ratio=7:3
::: col align=center image_width=100%
![UIN 截断风险示意图](uinmc/uin_transfer_risk.png)
:::
::: col
**预期路径**

A 依据 B 的 64 位 UIN 发起转账，资金应到达 B。

**故障路径**

64 bit source → 32 bit node，高位被截断并映射到另一用户。

**业务后果**

B 未收到资金，错误账户 C 却完成入账。
:::
::::

Note:
一图胜千言：用转账场景直观说明为什么 UIN 截断不是普通 Bug，而是会改变交易接收者的严重资损风险。

---

## 3. wxuin_t：将 UIN 从数值提升为领域类型

:::: cols ratio=10:11
::: col
```cpp title="wxuin_t.h"
struct wxuin_t {
 public:
  constexpr wxuin_t(uint64_t v) : value(v) {}
  operator uint64_t() const;
  bool operator==(const wxuin_t&) const;
 private:
  uint64_t value;
};

template <> struct std::hash<wxuin_t> {
  size_t operator()(const wxuin_t&) const;
};
```

```cpp
wxuin_t uin{raw};                        // SAFE
uint64_t r = static_cast<uint64_t>(uin); // GUARDED
uint32_t old = uin;                      // REJECTED
```
:::
::: col
**uint64_t**（64 位存储）+ **UIN 领域语义** = **wxuin_t**

| 级别 | 交互类型 | 策略 |
| --- | --- | --- |
| **SAFE** | wxuin_t ↔ wxuin_t | 同一领域类型，直接传递 |
| **GUARDED** | wxuin_t ↔ uint64_t | 显式构造，产生警告 |
| **REJECTED** | wxuin_t ↔ 32 位/有符号整型 | 编译期诊断报错 |
:::
::::

::: tip 静态分析契约
检查覆盖构造、赋值、显式转换、返回值、调用参数与模板实参；保留 64 位表示，禁止 UIN 语义无声丢失。
:::

Note:
为什么不直接把 uint32_t 换成 uint64_t？因为裸整型之间仍允许隐式窄化。引入 wxuin_t 将 UIN 从数值提升为独立领域类型，建立 SAFE / GUARDED / REJECTED 三层静态分析契约。

---

## 4. Proto 注解改变生成代码的 C++ 类型

:::: cols ratio=1:1
::: col
```protobuf title="Proto 契约"
message PayRequest {
  optional uint64 payer_uin = 1
    [(WxUin64Type) = "wxuin_t"];
}

service PayService {
  option (UinType) = "wxuin_t";
}
```
:::
::: col
```cpp title="AutoGen 生成的 C++ 接口"
class PayRequest {
 public:
  wxuin_t payer_uin() const;
  void set_payer_uin(wxuin_t value);
};

// returns wxuin_t, not uint64_t
```
:::
::::

- **Wire（uint64）**：线路上仍以 64 位 uint64 编码传输，保持协议兼容
- **Type（wxuin_t）**：进入 C++ 类型系统后，Getter / Setter 及 Service / Client 接口均使用 wxuin_t
- **Gate（编译期门禁）**：所有旧的 32 位调用点在编译与静态检查期立即暴露

Note:
讲清楚迁移的“源头”是怎么来的：在 Proto 上加注解，线路上仍兼容 uint64，但代码生成器生成的 C++ 接口已经变成 wxuin_t，从而把类型约束直接注入到业务代码的入口。

---

## 5. 服务端契约升级会把迁移要求传递给调用方

![服务端契约升级与调用方传播](uinmc/proto_contract_propagation_handwritten.png)

Note:
这张图直观连接了“微服务契约升级”和“UINMC 的定位”：① 服务端 Proto 契约升级 → ② Client 重新生成后，旧 32 位调用方在编译期暴露 → ③ UINMC 接力追踪调用方代码内部的跨文件传播。

---

## 6. 直观示例：uinmc 定位违规与 uinmf 自动改写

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

**执行 uinmc 静态检查**

```text
$ uinmc -c src/worker.cpp -p build/
worker.cpp:1:24: error [R15] 'local_uin' is uint32_t
worker.cpp:8:12: error [R3]  cannot convert wxuin_t
```
:::
::: col
**改写后（uinmf fmt -c src/worker.cpp -r）**

```cpp
void transfer(wxuin_t local_uin) {    // T3 参数
  std::vector<wxuin_t> recipients{    // T5 模板实参
      local_uin};
  for (wxuin_t uin : recipients)      // T1 局部变量
    send(uin);
}

void handle(const PayRequest& req) {
  wxuin_t payer = req.payer_uin();    // T1 局部变量
  transfer(payer);
}
```

**复检结果**

```text
$ uinmc -c src/worker.cpp -p build/
Checked 1 file, no issues found
```
:::
::::

Note:
用 10 行真实对比代码展示用户视角的效果：req.payer_uin() 产生的 wxuin_t 污点，沿局部变量、函数形参、std::vector 模板实参与 range-for 循环变量同步传播改写，改完后 uinmc 复检零诊断。

---

## 7. 总体架构：共享污点闭包驱动检查与修复

![UINMC 总体架构与不动点闭环](uinmc/uinmc_architecture_fixedpoint-handwritten-v1.png)

Note:
用这张总架构图承上启下，过渡到后面的算法原理：输入 C++/Proto/compile_commands → Clang AST/CFG/SourceManager → Analysis Core 构建共享 UIN 污点闭包图（绿色源、蓝色传播、红色非法窄化、灰色无关变量无边）→ 分别驱动 uinmc 诊断与 uinmf 重写，外层由全局不动点循环 + 缓存支撑。按向下箭头可看 R1–R17 与 T1–T8 规则速查表。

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

## 8. 核心算法 I：单 TU 交互图构建与 BFS 传播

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
**三个关键设计（防误污染）**

1. **统一透明剥离 nodeFor()**
   穿透隐式转换、括号、一元运算与单参构造，直达底层变量/字段节点
2. **选择性声明规范化**
   VarDecl 合并跨文件声明；**FunctionDecl 刻意不合并**，杜绝「函数体变量 → 规范形参 → 不同调用点实参」假路径
3. **外部库调用隔离**
   每个外部库调用点分配独立 Synth 节点，防止不同业务变量经同一库函数串味
:::
::::

Note:
核心算法第一页：单编译单元的 AST 构图 + Worklist BFS 传播 + 分类重写，右栏给出防误污染的三个编译器级细节。

---

## 9. 核心算法 II：跨 TU 不动点迭代与收敛证明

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
**有限格视角与系统优化**

1. **单调算子与有限步收敛**
   有限声明集合格 $L = (2^{\mathcal D}, \subseteq)$ 上，$F(S) = S \cup \bigcup_{tu} A_{tu}(S)$ 单调递增；$|S_0| \le \cdots \le |\mathcal D|$ 保证有限步收敛至**最小不动点 $S^*$**
2. **AST 磁盘缓存加速**
   Phase 2+ 复用缓存 AST，跳过 C++ 头文件预处理与模板解析，仅重跑图传播
3. **并发与缓存一致性**
   收敛后一次性落盘 + HeaderLock 协调共享头文件；缓存按模块 All-or-Nothing 校验
:::
::::

Note:
核心算法第二页：共享头文件作为跨 TU 汇合点写入 .taint.db；用有限格单调性证明有限步收敛且结果最小，同时交代 AST 磁盘缓存和 HeaderLock 工程优化。

---

## 10. Harness Engineering：让 AI 在可验证闭环中自主修复

![AI 代码修复 Harness 流程图](uinmc/harness_loop_handwritten.png)

:::: cols ratio=1:1:1
::: col
**Knowledge · 领域知识**
64 位生成规则 · 类型迁移模式（fix-uin Skill）
:::
::: col
**Tools · 确定性接口**
uinc 诊断 · uinmf 重写 · 构建与 diff
:::
::: col
**Guardrails · 验收门禁**
真实编译 + uinc 零报错 · 连续失败即停
:::
::::

::: tip 落地与认可
发起人 & 作者 · 获 **支付之星 / AI Coding 之星** · 已广泛落地 WXG 及微信多部门，成为 64 位 UIN 存量升级核心工具链。
:::

Note:
收尾升华到 Harness Engineering = 工具 + Skill + 反馈 + 验收：确定性编译器工具与 AI Agent 形成可验证闭环，开发者聚焦 Diff Review；最后亮出项目落地与奖项成果，欢迎面试官就任意环节深入交流。
