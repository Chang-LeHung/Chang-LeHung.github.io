## 1. 问题是什么？Proto 升级引发的连锁雪崩

微信 32 位 UIN（uint32_t，上限 ~42.9 亿）逼近饱和，协议（Protobuf）与业务代码需升级为 64 位强类型 **wxuin_t**。改动一个 Proto 字段，会在存量 C++ 代码中触发连锁反应：

```svg
<svg viewBox="0 0 880 245" width="880" height="245" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-r1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#dc2626"/>
    </marker>
    <marker id="arr-b1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#2563eb"/>
    </marker>
  </defs>

  <!-- Step 0: Proto source -->
  <rect x="16" y="42" width="166" height="96" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.8"/>
  <text x="99" y="67" text-anchor="middle" font-size="14" font-weight="700" fill="#1d4ed8">① Proto 升级</text>
  <text x="99" y="90" text-anchor="middle" font-size="12" fill="#334155">uint32 → wxuin_t</text>
  <text x="99" y="110" text-anchor="middle" font-size="11.5" fill="#2563eb">生成新 .pb.h 签名</text>
  <text x="99" y="128" text-anchor="middle" font-size="11" fill="#64748b">req.uin() 返回 64 位</text>

  <line x1="182" y1="90" x2="218" y2="90" stroke="#2563eb" stroke-width="1.8" marker-end="url(#arr-b1)"/>

  <!-- Step 1: Local / Struct / Template -->
  <rect x="224" y="20" width="198" height="140" rx="8" fill="#fef2f2" stroke="#dc2626" stroke-width="1.6"/>
  <text x="323" y="44" text-anchor="middle" font-size="14" font-weight="700" fill="#b91c1c">② 隐式窄化 &amp; 模板蔓延</text>
  <text x="323" y="70" text-anchor="middle" font-size="12" fill="#1e293b">uint32_t u = req.uin();</text>
  <text x="323" y="92" text-anchor="middle" font-size="12" fill="#1e293b">struct User { uint32_t uid; };</text>
  <text x="323" y="114" text-anchor="middle" font-size="12" fill="#1e293b">vector&lt;uint32_t&gt; ids;</text>
  <text x="323" y="142" text-anchor="middle" font-size="11.5" font-weight="700" fill="#dc2626">编译常无报错 → 高位静默截断!</text>

  <line x1="422" y1="90" x2="458" y2="90" stroke="#dc2626" stroke-width="1.8" marker-end="url(#arr-r1)"/>

  <!-- Step 2: Cross-TU -->
  <rect x="464" y="20" width="186" height="140" rx="8" fill="#fef2f2" stroke="#dc2626" stroke-width="1.6"/>
  <text x="557" y="44" text-anchor="middle" font-size="14" font-weight="700" fill="#b91c1c">③ 跨头文件传播</text>
  <text x="557" y="72" text-anchor="middle" font-size="12" fill="#334155">common.h 被数十个</text>
  <text x="557" y="92" text-anchor="middle" font-size="12" fill="#334155">.cpp 同时引用</text>
  <text x="557" y="118" text-anchor="middle" font-size="12" fill="#1e293b">A.cpp → f1 → B.cpp</text>
  <text x="557" y="142" text-anchor="middle" font-size="11.5" font-weight="700" fill="#dc2626">单文件视角漏改严重</text>

  <line x1="650" y1="90" x2="686" y2="90" stroke="#dc2626" stroke-width="1.8" marker-end="url(#arr-r1)"/>

  <!-- Step 3: Side effects -->
  <rect x="692" y="20" width="172" height="140" rx="8" fill="#fff7ed" stroke="#ea580c" stroke-width="1.6"/>
  <text x="778" y="44" text-anchor="middle" font-size="14" font-weight="700" fill="#c2410c">④ 调用点与下游边界</text>
  <text x="778" y="72" text-anchor="middle" font-size="12" fill="#1e293b">LOG("uin=%u", u);</text>
  <text x="778" y="94" text-anchor="middle" font-size="12" fill="#1e293b">std::to_string(u);</text>
  <text x="778" y="116" text-anchor="middle" font-size="12" fill="#334155">下游未升级 Proto</text>
  <text x="778" y="142" text-anchor="middle" font-size="11.5" font-weight="700" fill="#c2410c">需同步适配 &amp; 显式转换</text>

  <text x="440" y="198" text-anchor="middle" font-size="13.5" fill="#475569">人工逐层翻代码：工作量巨大、极易漏改；正则批量替换：看不懂类型、模板与修饰符，极易改坏代码</text>
  <text x="440" y="224" text-anchor="middle" font-size="13.5" font-weight="700" fill="#1e293b">核心诉求：编译器级语义精度 + 跨编译单元自动传播 + 确定性验收门禁</text>
</svg>
```

Note:
面试开场先用这张图让面试官 15 秒直观感受到痛点：32 位 UIN 逼近 42.9 亿上限，从 Proto 字段升级为 wxuin_t 开始，会在存量 C++ 代码里像多米诺骨牌一样扩散——隐式截断无报错、模板容器、跨头文件多 cpp 传播、日志格式化与下游未升级 Proto 边界。人工改不过来，正则看不懂语义。

---

## 2. 直观解法：我们如何端到端解决？

把“人工满仓库找变量”转化为 **「像染色一样自动传播 + 强类型围栏兜底 + AI 收口长尾」** 的四步闭环：

```svg
<svg viewBox="0 0 880 210" width="880" height="210" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-s2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#475569"/>
    </marker>
  </defs>

  <rect x="16" y="24" width="192" height="148" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="112" y="50" text-anchor="middle" font-size="14" font-weight="700" fill="#1d4ed8">Step 1 · 定位源头</text>
  <text x="112" y="76" text-anchor="middle" font-size="12.5" fill="#1e293b">Proto 依赖追踪</text>
  <text x="112" y="99" text-anchor="middle" font-size="12" fill="#475569">从 .proto / 报错头文件</text>
  <text x="112" y="118" text-anchor="middle" font-size="12" fill="#475569">反查关联 .pb.h 与业务</text>
  <text x="112" y="137" text-anchor="middle" font-size="12" fill="#475569">模块 C++ 文件集合</text>
  <text x="112" y="160" text-anchor="middle" font-size="11.5" font-weight="700" fill="#2563eb">精准圈定迁移范围</text>

  <line x1="208" y1="98" x2="234" y2="98" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s2)"/>

  <rect x="240" y="24" width="192" height="148" rx="8" fill="#f8fafc" stroke="#475569" stroke-width="1.6"/>
  <text x="336" y="50" text-anchor="middle" font-size="14" font-weight="700" fill="#1e293b">Step 2 · 强类型围栏</text>
  <text x="336" y="76" text-anchor="middle" font-size="12.5" fill="#1e293b">uinc 静态检查</text>
  <text x="336" y="99" text-anchor="middle" font-size="12" fill="#475569">wxuin_t ↔ 32位直接报错</text>
  <text x="336" y="118" text-anchor="middle" font-size="12" fill="#475569">R1–R17 覆盖强转/运算</text>
  <text x="336" y="137" text-anchor="middle" font-size="12" fill="#475569">命名泄露与容器实参</text>
  <text x="336" y="160" text-anchor="middle" font-size="11.5" font-weight="700" fill="#334155">暴露全部隐式截断点</text>

  <line x1="432" y1="98" x2="458" y2="98" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s2)"/>

  <rect x="464" y="24" width="192" height="148" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.8"/>
  <text x="560" y="50" text-anchor="middle" font-size="14" font-weight="700" fill="#15803d">Step 3 · 污点染色改写</text>
  <text x="560" y="76" text-anchor="middle" font-size="12.5" fill="#1e293b">taint 自动迁移</text>
  <text x="560" y="99" text-anchor="middle" font-size="12" fill="#475569">从 wxuin_t 种子出发</text>
  <text x="560" y="118" text-anchor="middle" font-size="12" fill="#475569">沿赋值/调用/字段/模板</text>
  <text x="560" y="137" text-anchor="middle" font-size="12" fill="#475569">跨 TU 不动点自动重写</text>
  <text x="560" y="160" text-anchor="middle" font-size="11.5" font-weight="700" fill="#16a34a">自动化完成 80%+ 迁移</text>

  <line x1="656" y1="98" x2="682" y2="98" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s2)"/>

  <rect x="688" y="24" width="176" height="148" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="776" y="50" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">Step 4 · AI 门禁收口</text>
  <text x="776" y="76" text-anchor="middle" font-size="12.5" fill="#1e293b">Agent + Skill 闭环</text>
  <text x="776" y="99" text-anchor="middle" font-size="12" fill="#475569">消费 uinc JSON 诊断</text>
  <text x="776" y="118" text-anchor="middle" font-size="12" fill="#475569">处理外部边界与业务语义</text>
  <text x="776" y="137" text-anchor="middle" font-size="12" fill="#475569">编译 + uinc 零报错验收</text>
  <text x="776" y="160" text-anchor="middle" font-size="11.5" font-weight="700" fill="#7b1fa2">开发者聚焦 Diff Review</text>

  <text x="440" y="198" text-anchor="middle" font-size="13" fill="#64748b">核心思想：先用确定性编译器工具把主体传播改干净、给出精确事实真值，再让 AI Agent 在编译门禁下收口长尾</text>
</svg>
```

::: tip 核心成果与认可
发起人 & 作者 · 获 **支付之星 / AI Coding 之星** · 已广泛落地 WXG 及微信多部门，成为 64 位 UIN 存量升级的核心工具链。
:::

Note:
在进入具体架构和算法伪代码前，用这一页建立完整心智模型：1) 顺着 Proto 依赖圈范围；2) 用 uinc 强类型围栏把所有 32 位截断点暴露出来；3) 用 taint 像“染色”一样从种子出发跨文件自动重写 80%+ 机械代码；4) 剩余外部边界由 AI Agent 对照 JSON 诊断和编译门禁收口。接下来展开系统架构和两个核心算法。

---

## 3. 总体架构：双引擎 + Python 编排 + AI 闭环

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
  <text x="603" y="154" text-anchor="middle" font-size="11" fill="#64748b">反查关联 .proto</text>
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

- **关注点分离**：C++ 引擎静态链接 LLVM/Clang 保证语义精度；Python 层负责多进程调度、Proto 依赖反查、跨 TU 不动点与本地缓存服务
- **类型安全格**：wxuin_t ↔ wxuin_t 放行；wxuin_t ↔ uint64_t 告警；wxuin_t ↔ 32 位/其他整型直接报错阻断

Note:
一页讲清系统分层：底层 C++ 双引擎（查 + 改），中层 Python 编排（并行 + Proto 依赖追踪 + 跨 TU 收敛 + 缓存），上层 CLI 与 AI Skill。如果面试官想看 R1–R17 与 T1–T8 规则细节，按向下箭头展开速查表。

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

## 4. 核心算法 I：单 TU 交互图构建与 BFS 传播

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
进入算法原理第一页：左栏用英文伪代码呈现 Phase 1 构图 → Phase 2 BFS → Phase 3 归类重写；右栏提炼 3 个真正体现编译器功底的 AST 设计细节（nodeFor 透明剥离、FunctionDecl 不规范化、库函数 Synth 隔离）。

---

## 5. 核心算法 II：跨 TU 不动点迭代与 AST 缓存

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
核心算法第二页：解决单 TU 无法跨共享头文件传播的根本问题。重点讲清楚为什么能在大型 C++ 仓库跑得动——Phase 1 落盘 Clang AST，后续迭代只换 seed-db 不重解析 C++；且四元组 (real_path, line, col, kind) 消除了重载、匿名结构体与软链路径歧义。

---

## 6. 跨 TU 收敛闭环与可观测排障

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

## 7. AI 协同范式与总结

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
