## 1. 问题定义与核心贡献

**背景与挑战**：微信 32 位 UIN（uint32_t，上限 ~42.9 亿）升级至 64 位强类型包装 wxuin_t。存量 C++ 代码库中存在**隐式截断静默发生**、**深层调用链与模板容器传播**、**跨头文件多编译单元耦合**三大难题，人工或正则替换均不可靠。

**核心贡献（Core Contributions）**

1. **强类型静态检查（uinc）**：基于 Clang AST 建立 wxuin_t 类型格与 R1–R17 规则族，将隐式窄化截断前置为编译期确定性报错
2. **跨编译单元污点自动迁移（taint）**：提出「AST 交互图 + 跨 TU 不动点迭代 + AST 磁盘缓存」算法，自动重写变量、字段、函数签名、模板实参与调用点
3. **确定性工具 × AI 闭环**：以静态分析提供确定性重写与 Ground Truth 诊断，结合 Skill 与编译门禁驱动 AI Agent 收口长尾边界

::: tip 落地与认可
发起人 & 作者 · 获 **支付之星 / AI Coding 之星** · 已广泛落地 WXG 及微信多部门，成为 64 位 UIN 存量升级核心工具链。
:::

Note:
30 秒像介绍论文一样开场：先给 1 句话问题定义，再直接抛出 3 个核心贡献（静态检查底座、跨 TU 污点迁移算法、确定性工具 × AI 闭环）和落地结果，把面试官的注意力立刻聚焦在核心创新点上。

---

## 2. 总体架构与核心流程

```svg
<svg viewBox="0 0 880 278" width="880" height="278" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-s" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#475569"/>
    </marker>
    <marker id="arr-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#7b1fa2"/>
    </marker>
  </defs>

  <!-- Layer 1: Interaction & AI -->
  <rect x="20" y="12" width="840" height="62" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="40" y="48" font-size="14" font-weight="700" fill="#7b1fa2">交互与 AI 协同层</text>
  <rect x="190" y="23" width="150" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="265" y="48" text-anchor="middle" font-size="13" fill="#1e293b">CLI (uinmc / uinmf)</text>
  <rect x="358" y="23" width="155" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="435" y="48" text-anchor="middle" font-size="13" fill="#1e293b">IDE Agent Skills</text>
  <rect x="531" y="23" width="150" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="606" y="48" text-anchor="middle" font-size="13" fill="#1e293b">结构化 JSON 诊断</text>
  <rect x="699" y="23" width="145" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="771" y="48" text-anchor="middle" font-size="13" fill="#1e293b">编译验收门禁</text>

  <line x1="265" y1="74" x2="265" y2="104" stroke="#7b1fa2" stroke-width="1.6" marker-end="url(#arr-p)"/>
  <line x1="606" y1="104" x2="606" y2="74" stroke="#7b1fa2" stroke-width="1.6" marker-end="url(#arr-p)"/>

  <!-- Layer 2: Python Orchestration -->
  <rect x="20" y="106" width="840" height="68" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="40" y="145" font-size="14" font-weight="700" fill="#1d4ed8">Python 工程编排层</text>
  <rect x="190" y="118" width="145" height="44" rx="6" fill="#fff" stroke="#60a5fa" stroke-width="1.3"/>
  <text x="262" y="137" text-anchor="middle" font-size="13" fill="#1e293b">多进程调度池</text>
  <text x="262" y="154" text-anchor="middle" font-size="11" fill="#64748b">compile_commands</text>
  <rect x="353" y="118" width="160" height="44" rx="6" fill="#fff" stroke="#60a5fa" stroke-width="1.3"/>
  <text x="433" y="137" text-anchor="middle" font-size="13" fill="#1e293b">跨 TU 不动点循环</text>
  <text x="433" y="154" text-anchor="middle" font-size="11" fill="#64748b">AST 缓存 + seed-db</text>
  <rect x="531" y="118" width="145" height="44" rx="6" fill="#fff" stroke="#60a5fa" stroke-width="1.3"/>
  <text x="603" y="137" text-anchor="middle" font-size="13" fill="#1e293b">Proto 依赖追踪</text>
  <text x="603" y="154" text-anchor="middle" font-size="11" fill="#64748b">定位受影响 C++</text>
  <rect x="694" y="118" width="150" height="44" rx="6" fill="#fff" stroke="#60a5fa" stroke-width="1.3"/>
  <text x="769" y="137" text-anchor="middle" font-size="13" fill="#1e293b">本地缓存服务</text>
  <text x="769" y="154" text-anchor="middle" font-size="11" fill="#64748b">uinmcd / TaintCache</text>

  <line x1="262" y1="174" x2="262" y2="202" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s)"/>
  <line x1="603" y1="174" x2="603" y2="202" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s)"/>

  <!-- Layer 3: Clang/LLVM C++ Core -->
  <rect x="20" y="204" width="405" height="64" rx="8" fill="#f8fafc" stroke="#475569" stroke-width="1.6"/>
  <text x="222" y="229" text-anchor="middle" font-size="15" font-weight="700" fill="#1e293b">uinc（静态类型检查引擎）</text>
  <text x="222" y="252" text-anchor="middle" font-size="12.5" fill="#475569">Clang AST / SourceManager · R1–R17 规则</text>

  <rect x="455" y="204" width="405" height="64" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
  <text x="657" y="229" text-anchor="middle" font-size="15" font-weight="700" fill="#15803d">taint（污点传播与重写引擎）</text>
  <text x="657" y="252" text-anchor="middle" font-size="12.5" fill="#166534">AST 交互图 → BFS 传播 → TypeLoc 重写 → DOT 图</text>
</svg>
```

- **关注点分离**：C++ 引擎静态链接 LLVM/Clang 保证语义精度；Python 层负责多进程调度、跨文件不动点与缓存
- **类型安全格**：wxuin_t ↔ wxuin_t 放行；wxuin_t ↔ uint64_t 告警；wxuin_t ↔ 32 位/其他整型直接报错阻断

Note:
一页讲清系统分层：底层 C++ 双引擎（查 + 改），中层 Python 编排（并行 + 跨 TU 收敛 + 缓存），上层 CLI 与 AI Skill。如果面试官想看 R1–R17 与 T1–T8 规则细节，按向下箭头即可展开速查表。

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

## 3. 核心算法 I：单 TU 交互图构建与 BFS 传播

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
这是核心算法第一页：左栏用标准伪代码呈现 Phase 1 构图 → Phase 2 BFS → Phase 3 归类重写；右栏提炼 3 个真正体现编译器功底的 AST 设计细节（nodeFor 透明剥离、FunctionDecl 不规范化、库函数 Synth 隔离）。

---

## 4. 核心算法 II：跨 TU 不动点迭代与 AST 缓存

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
**三个系统工程性质**

1. **有限步收敛保证**
   声明集合有限且传播算子单调（$S_0 \subseteq S_1$），必在有限轮到达不动点 $S^*$
2. **AST 磁盘缓存加速**
   Phase 2+ 跳过昂贵的 C++ 头文件预处理与模板解析，仅重跑图传播
3. **并发与缓存一致性**
   收敛后才落盘改写 + header-lock 消除共享头文件写竞态；持久化缓存按模块 All-or-Nothing 校验
:::
::::

Note:
这是核心算法第二页：解决单 TU 无法跨共享头文件传播的根本问题。重点讲清楚为什么能在大型 C++ 仓库跑得动——Phase 1 落盘 Clang AST，后续迭代只换 seed-db 不重解析 C++；且四元组 (real_path, line, col, kind) 消除了重载、匿名结构体与软链路径歧义。

---

## 5. 核心收敛闭环与可观测性

```svg
<svg viewBox="0 0 880 245" width="880" height="245" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-d3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#475569"/>
    </marker>
    <marker id="arr-p3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#7b1fa2"/>
    </marker>
    <marker id="arr-g3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#16a34a"/>
    </marker>
  </defs>

  <rect x="16" y="30" width="186" height="78" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="109" y="55" text-anchor="middle" font-size="14" font-weight="700" fill="#1d4ed8">Phase 1 · 初次解析</text>
  <text x="109" y="76" text-anchor="middle" font-size="12" fill="#334155">--no-rewrite 仅分析</text>
  <text x="109" y="95" text-anchor="middle" font-size="12" fill="#2563eb">序列化 Clang AST 落盘</text>

  <line x1="202" y1="69" x2="246" y2="69" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-d3)"/>

  <rect x="252" y="30" width="184" height="78" rx="8" fill="#f8fafc" stroke="#64748b" stroke-width="1.6"/>
  <text x="344" y="55" text-anchor="middle" font-size="14" font-weight="700" fill="#1e293b">汇总 .taint.db</text>
  <text x="344" y="76" text-anchor="middle" font-size="12" fill="#475569">集合 S_new 与 S_prev 比对</text>
  <text x="344" y="95" text-anchor="middle" font-size="11.5" fill="#64748b">(real_path, line, col, kind)</text>

  <line x1="436" y1="69" x2="482" y2="69" stroke="#7b1fa2" stroke-width="1.8" marker-end="url(#arr-p3)"/>

  <rect x="488" y="34" width="144" height="70" rx="14" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="560" y="64" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">S_new == S_prev ?</text>
  <text x="560" y="86" text-anchor="middle" font-size="12" fill="#6b21a8">是否收敛到不动点</text>

  <line x1="632" y1="69" x2="682" y2="69" stroke="#16a34a" stroke-width="1.8" marker-end="url(#arr-g3)"/>
  <text x="656" y="58" text-anchor="middle" font-size="12" font-weight="700" fill="#15803d">是</text>

  <rect x="688" y="30" width="176" height="78" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.8"/>
  <text x="776" y="55" text-anchor="middle" font-size="14" font-weight="700" fill="#15803d">Final Write Phase</text>
  <text x="776" y="76" text-anchor="middle" font-size="12" fill="#166534">一次性生成 .taint.*</text>
  <text x="776" y="95" text-anchor="middle" font-size="11.5" fill="#166534">header-lock 防并发冲突</text>

  <path d="M560,104 L560,176 L442,176" fill="none" stroke="#7b1fa2" stroke-width="1.8" stroke-dasharray="6,4" marker-end="url(#arr-p3)"/>
  <text x="502" y="164" text-anchor="middle" font-size="12" font-weight="700" fill="#7b1fa2">否：发现新污点</text>

  <rect x="252" y="140" width="184" height="72" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.6"/>
  <text x="344" y="166" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">Phase 2..N · 增量重跑</text>
  <text x="344" y="187" text-anchor="middle" font-size="12" fill="#334155">直接加载磁盘 AST 缓存</text>
  <text x="344" y="204" text-anchor="middle" font-size="11.5" fill="#6b21a8">注入全量 --seed-db</text>

  <path d="M252,176 L226,176 L226,91 L248,91" fill="none" stroke="#7b1fa2" stroke-width="1.6" stroke-dasharray="6,4" marker-end="url(#arr-p3)"/>

  <text x="440" y="236" text-anchor="middle" font-size="13" fill="#64748b">全量收敛前零磁盘重写，避免中间态污染；单次解析 + 多轮轻量传播兼顾完备性与吞吐</text>
</svg>
```

- **Sound vs Complete 权衡**：默认严格模式（零误报优先）；-t 开启模板感知覆盖更多实例化场景
- **可观测排障（uinmf dot）**：绿色 = 初始种子，浅蓝 = 传播到达；真实案例中秒级定位 uint32_t uIndex 因命中 --seed-pattern uin（**uIn**dex）被误改，经 --seed-exclude u[A-Z] 精准止损

Note:
把上一页的伪代码用直观流程图收束，再补一个 15 秒的真实排障案例（uIndex → dot 绿点无入边 → --seed-exclude u[A-Z]），证明工具不仅算法扎实，而且在真实业务仓库里可观测、好排障。

---

## 6. AI 协同范式与总结

:::: cols ratio=1:1
::: col
**确定性工具 × AI Agent 分工**

- **Uinmc（确定性底座）**：承担主体机械传播与类型重写，输出编译器级 JSON 诊断（Ground Truth），消除 LLM 幻觉与上下文瓶颈
- **AI Agent（长尾收口）**：加载内置 Skill，围绕 JSON 诊断 + 编译验收门禁迭代修复外部接口适配与语义边界
- **工程师**：聚焦架构边界与关键 Diff Review
:::
::: col
**核心方法论总结**

1. **编译器基础设施是安全底座**：基于 Clang AST / TypeLoc / SourceManager 处理宏、模板与复合修饰符
2. **图论与系统工程结合**：交互图 + 跨 TU 不动点 + AST 缓存 + 头文件并发锁，支撑大型工业仓库
3. **确定性优先、AI 补齐长尾**：让工具与 Agent 各司其职，实现跨部门规模化落地
:::
::::

::: tip 延伸交流方向
Clang LibTooling 性能优化 · C++ 模板与宏重写边界 · 静态分析与 Coding Agent 的协同架构。
:::

Note:
简洁收尾：把整个项目拔高到“编译器静态分析 × AI Coding”的工程范式，邀请面试官按兴趣深入某个技术点。
