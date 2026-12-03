## 1. 结论先行：背景与核心成果

:::: cols ratio=11:10
::: col
**业务背景**

- 微信历史使用 32 位 uint32_t 存储 UIN（上限约 42.9 亿），号段空间接近饱和
- 引入 64 位强类型包装 wxuin_t 替代裸整型，但存量 C++ 代码规模庞大、调用链深，人工逐层改写极易遗漏或引发隐式截断

**核心方案**

- 构建 **Clang/LLVM 双引擎**（uinc 静态检查 + taint 自动迁移）与 **Python 工程编排**
- 结合结构化诊断、Agent Skill 与编译验收门禁，实现确定性工具与 AI Agent 协同迁移
:::
::: col
| 模块 | 核心能力 |
| --- | --- |
| 静态检查 (uinc) | R1–R17 类型安全规则族，阻断 32 位截断与非法转换 |
| 自动迁移 (taint) | AST 交互图 + BFS 污点传播 + T1–T8 / C1 自动重写 |
| 跨编译单元分析 | 多轮不动点迭代 + Clang AST 磁盘缓存 + 头文件并发锁 |
| 工程与 AI 协同 | 多进程并行、Proto 依赖追踪、本地缓存服务与 IDE Skill |
:::
::::

::: tip 落地与认可
作为发起人 & 作者从零打造，获评 **支付之星 / AI Coding 之星**，已广泛落地 WXG 及微信多部门，成为 64 位 UIN 存量升级的核心工具链。
:::

Note:
面试开场 30 秒亮明背景与成果（STAR 的 S + R）：微信 32 位 UIN 号段逼近 42.9 亿上限，全量升级 64 位强类型 wxuin_t。面对海量存量 C++ 代码，我设计并实现了 Uinmc 框架：底层用 Clang/LLVM 做了类型检查器 uinc 和污点自动迁移器 taint，中层用 Python 做多进程调度、跨编译单元不动点迭代与 AST 缓存，上层通过结构化诊断和 Skill 驱动 AI Agent 完成长尾修复。项目在 WXG 及多部门广泛落地，获得支付之星和 AI Coding 之星。下面按“升级难点 → 总体架构 → 静态检查 → 污点分析与重写 → 跨 TU 不动点 → 误报治理 → AI 协同”展开。

---

## 2. 为什么不能只靠正则或人工？四大核心难点

:::: cols ratio=1:1
::: col
**① 隐式截断与静默溢出**

- C++ 整型隐式转换规则宽松，64 位 wxuin_t 经 uint32_t / int 传递或比较时往往**编译无报错，运行期高位静默截断**

**② 深层调用链与模板容器**

- 一个 UIN 贯穿局部变量、结构体字段、函数形参/返回值、指针/引用以及 std::vector / std::map 等模板实参
- 必须保留 const、*、&、数组等复合类型修饰符，正则替换极易破坏语法
:::
::: col
**③ 跨编译单元（Cross-TU）传播**

- 共享头文件中的结构体字段或函数签名被数十个 .cpp 引用
- 单文件视角只能发现局部污点，必须跨 TU 迭代求闭包

**④ 调用点副作用与边界兼容**

- 日志格式化（如 %u / %lu）、std::to_string、取模运算等调用点需同步改写
- 外部未升级模块边界需要显式转换，不能一刀切
:::
::::

::: note 工程核心诉求
需要同时具备 **编译器级语义精度**（看懂 AST、类型与模板）、**仓库级跨文件传播能力**，以及 **可解释、可回溯的排障手段**。
:::

Note:
这一页用来回答“为什么不写个脚本或直接让大模型全文搜索替换？”核心四点：C++ 隐式截断静默、复杂类型修饰与模板实参、跨头文件/多 TU 传播、调用点副作用（printf/to_string 等）。如果面试官追问为什么引入 wxuin_t 包装类型而不是直接全量换 uint64_t，按向下箭头展开补充页。

--

## 补充：为什么引入 wxuin_t 而不是直接换 uint64_t？

如果直接把 uint32_t 改为 uint64_t，C++ 仍允许 uint64_t 与 uint32_t / int 自由隐式互转，无法在编译或静态检查期拦截漏改点。引入强类型包装 **wxuin_t** 建立三层类型格（Type Lattice）：

| 交互类型组合 | 语义判定 | 处理策略 |
| --- | --- | --- |
| **wxuin_t ↔ wxuin_t** | 完全类型安全 | 直接放行 |
| **wxuin_t ↔ uint64_t** | 64 位无截断风险，但不推荐裸用 | 发出 **Warning**，建议显式花括号初始化 wxuin_t{v} |
| **wxuin_t ↔ int / uint32_t 等** | 存在 32 位截断或符号错误风险 | 发出 **Error**，强制阻断合入 |

::: tip 演进价值
借助 wxuin_t 的类型边界，把“靠人眼找漏改”转化为**可被静态分析器和编译器捕获的类型系统问题**。
:::

Note:
这是一个很能体现类型系统设计意识的追问点：用名义类型（nominal type）包装替代裸整型，才能让静态分析器精确识别哪些变量是 UIN 语义、哪些只是普通整数。

---

## 3. 总体架构：双引擎 + Python 编排 + AI 闭环

```svg
<svg viewBox="0 0 880 280" width="880" height="280" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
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
  <text x="40" y="36" font-size="14" font-weight="700" fill="#7b1fa2">交互与 AI 协同层</text>
  <rect x="190" y="23" width="150" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="265" y="48" text-anchor="middle" font-size="13" fill="#1e293b">CLI (uinmc / uinmf)</text>
  <rect x="358" y="23" width="155" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="435" y="48" text-anchor="middle" font-size="13" fill="#1e293b">IDE Agent Skills</text>
  <rect x="531" y="23" width="150" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="606" y="48" text-anchor="middle" font-size="13" fill="#1e293b">结构化 JSON 诊断</text>
  <rect x="699" y="23" width="145" height="40" rx="6" fill="#fff" stroke="#a855f7" stroke-width="1.3"/>
  <text x="771" y="48" text-anchor="middle" font-size="13" fill="#1e293b">编译验收门禁</text>

  <!-- Arrows Layer 1 <-> Layer 2 -->
  <line x1="265" y1="74" x2="265" y2="104" stroke="#7b1fa2" stroke-width="1.6" marker-end="url(#arr-p)"/>
  <line x1="606" y1="104" x2="606" y2="74" stroke="#7b1fa2" stroke-width="1.6" marker-end="url(#arr-p)"/>

  <!-- Layer 2: Python Orchestration -->
  <rect x="20" y="106" width="840" height="68" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="40" y="132" font-size="14" font-weight="700" fill="#1d4ed8">Python 工程编排层</text>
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

  <!-- Arrows Layer 2 -> Layer 3 -->
  <line x1="262" y1="174" x2="262" y2="202" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s)"/>
  <line x1="603" y1="174" x2="603" y2="202" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s)"/>

  <!-- Layer 3: Clang/LLVM C++ Core -->
  <rect x="20" y="204" width="405" height="64" rx="8" fill="#f8fafc" stroke="#475569" stroke-width="1.6"/>
  <text x="222" y="229" text-anchor="middle" font-size="15" font-weight="700" fill="#1e293b">uinc（静态类型检查引擎）</text>
  <text x="222" y="252" text-anchor="middle" font-size="12.5" fill="#475569">Clang AST / SourceManager · R1–R17 规则 · 诊断输出</text>

  <rect x="455" y="204" width="405" height="64" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
  <text x="657" y="229" text-anchor="middle" font-size="15" font-weight="700" fill="#15803d">taint（污点传播与重写引擎）</text>
  <text x="657" y="252" text-anchor="middle" font-size="12.5" fill="#166534">AST Matcher 构图 → BFS 传播 → TypeLoc 重写 → DOT 图</text>
</svg>
```

- **职责分离**：C++ 二进制静态链接 LLVM/Clang，专注单 TU 语义精确分析与源码改写；Python 层负责并行调度、跨文件不动点收敛、缓存与交互体验
- **开箱即用**：uinc / taint 随 Python 包一起分发，无需业务开发手动编译 LLVM

Note:
强调架构分层的工程考量：为什么用 C++ + Python 混合架构？Clang LibTooling 必须用 C++ 才能零开销访问完整 AST/TypeLoc/Rewriter；而多进程调度、compile_commands 解析、FastAPI 本地缓存服务 uinmcd、Graphviz 路径过滤、Agent Skill 同步用 Python 迭代极快，且双引擎静态链接打包后业务侧 pip install 即可使用。

---

## 4. 静态检查引擎 uinc：17 类类型安全规则

:::: cols ratio=11:9
::: col
| 规则族 | 覆盖场景 | 级别 |
| --- | --- | --- |
| **R1–R2** | 构造函数转换（非 uint64_t / 建议花括号） | Error / Warn |
| **R3–R4** | 用户定义转换（operator 隐式转换） | Error / Warn |
| **R5–R6** | 显式强转（static_cast / C 风格强转） | Error / Warn |
| **R7–R8** | 函数调用参数 / 返回值隐式转换 | Warn |
| **R9–R13** | 二元算术、比较运算与直接初始化 | Error / Warn |
| **R15** | 变量名命中 UIN 命名模式但类型为裸整型 | Error / Warn |
| **R16–R17** | 经数据流间接关联 wxuin_t 的整型与容器模板实参 | Error / Warn |
:::
::: col
**关键工程细节**

- **Clang 原生诊断体验**：注册自定义 DiagID，借助 Lexer::MeasureTokenLength 精确展开 Token 区间高亮源码
- **宏展开崩溃防护**：检测 isMacroID()，跳过虚拟宏位置的手动偏移计算，避免复杂业务宏导致 SourceLocation 越界崩溃
- **函数调用上下文定位**：R1/R2/R3/R4/R13 均提供 FuncCall 变体，直接附带被调函数声明位置，减少人工顺藤摸瓜成本
:::
::::

Note:
介绍 uinc 时突出两点：一是规则体系完整，不仅检查显式/隐式类型转换（R1–R13），还通过 R15 捕获命名泄露、通过 R16/R17 捕获间接传播与容器模板实参；二是工程健壮性——处理 C++ 宏展开时的 SourceRange 坑（isMacroID 防护），这是真正跑在工业级大型 C++ 仓库里才会踩到的坑。向下箭头可看实际诊断与 JSON 输出示例。

--

## 补充：uinc 诊断输出与结构化 JSON 契约

:::: cols ratio=11:9
::: col
```text title="终端高亮诊断输出"
src/worker.cpp:42:14: error: [R15: wechat-uin-name-pattern-error]
  variable 'local_uin' matches UIN name pattern
  but has non-wxuin_t type 'uint32_t'; type must be wxuin_t
    42 | void process(uint32_t local_uin) {
       |              ~~~~~~~~~^~~~~~~~~
```

- 终端自动检测 TTY 与 NO_COLOR，管道重定向时不污染日志
- 支持 --show-proto-deps 同步输出关联的 Proto 头文件依赖
:::
::: col
```json title="供 CI 与 AI Agent 消费的 JSON"
{
  "total_issues": 2,
  "files_count": 1,
  "files": [{
    "file": "src/worker.cpp",
    "issues": [{
      "error": "src/worker.cpp:42:14: error: [R15: ...] ...",
      "code": [
        "  42 | void process(uint32_t local_uin) {",
        "     |              ~~~~~~~~~^~~~~~~~~"
      ]
    }]
  }]
}
```
:::
::::

---

## 5. 自动迁移 taint：交互图构建与 BFS 传播

```svg
<svg viewBox="0 0 880 265" width="880" height="265" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-b2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#2563eb"/>
    </marker>
    <marker id="arr-g2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#16a34a"/>
    </marker>
  </defs>

  <!-- Phase 1 -->
  <rect x="16" y="20" width="256" height="196" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="144" y="46" text-anchor="middle" font-size="15" font-weight="700" fill="#1d4ed8">Phase 1 · AST 交互图构建</text>
  <rect x="32" y="62" width="224" height="42" rx="5" fill="#fff" stroke="#93c5fd" stroke-width="1.2"/>
  <text x="144" y="80" text-anchor="middle" font-size="13" fill="#1e293b">4 类 AST Matcher 回调</text>
  <text x="144" y="97" text-anchor="middle" font-size="11.5" fill="#64748b">Decl / Expr / Stmt / Call</text>
  <rect x="32" y="114" width="224" height="42" rx="5" fill="#fff" stroke="#93c5fd" stroke-width="1.2"/>
  <text x="144" y="132" text-anchor="middle" font-size="13" fill="#1e293b">nodeFor() 单一入口</text>
  <text x="144" y="149" text-anchor="middle" font-size="11.5" fill="#64748b">剥离透明转换/括号/一元运算</text>
  <rect x="32" y="166" width="224" height="36" rx="5" fill="#dbeafe" stroke="#60a5fa" stroke-width="1.2"/>
  <text x="144" y="189" text-anchor="middle" font-size="12.5" font-weight="700" fill="#1e40af">输出无向交互图 Graph(V, E)</text>

  <line x1="272" y1="118" x2="306" y2="118" stroke="#2563eb" stroke-width="1.8" marker-end="url(#arr-b2)"/>

  <!-- Phase 2 -->
  <rect x="312" y="20" width="256" height="196" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="440" y="46" text-anchor="middle" font-size="15" font-weight="700" fill="#7b1fa2">Phase 2 · BFS 污点传播</text>
  <rect x="328" y="62" width="224" height="42" rx="5" fill="#fff" stroke="#c084fc" stroke-width="1.2"/>
  <text x="440" y="80" text-anchor="middle" font-size="13" fill="#1e293b">多源初始种子 (Seeds)</text>
  <text x="440" y="97" text-anchor="middle" font-size="11.5" fill="#64748b">wxuin_t · 命名正则 · seed-db</text>
  <rect x="328" y="114" width="224" height="42" rx="5" fill="#fff" stroke="#c084fc" stroke-width="1.2"/>
  <text x="440" y="132" text-anchor="middle" font-size="13" fill="#1e293b">传播过滤与屏障</text>
  <text x="440" y="149" text-anchor="middle" font-size="11.5" fill="#64748b">--block-func-regex 阻断误扩散</text>
  <rect x="328" y="166" width="224" height="36" rx="5" fill="#f3e8ff" stroke="#a855f7" stroke-width="1.2"/>
  <text x="440" y="189" text-anchor="middle" font-size="12.5" font-weight="700" fill="#6b21a8">归类为 RewriteSets (T1–T8)</text>

  <line x1="568" y1="118" x2="602" y2="118" stroke="#16a34a" stroke-width="1.8" marker-end="url(#arr-g2)"/>

  <!-- Phase 3 -->
  <rect x="608" y="20" width="256" height="196" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
  <text x="736" y="46" text-anchor="middle" font-size="15" font-weight="700" fill="#15803d">Phase 3 · TaintPipeline 重写</text>
  <rect x="624" y="62" width="224" height="42" rx="5" fill="#fff" stroke="#86efac" stroke-width="1.2"/>
  <text x="736" y="80" text-anchor="middle" font-size="13" fill="#1e293b">TypeLocRewriter (T1–T8)</text>
  <text x="736" y="97" text-anchor="middle" font-size="11.5" fill="#64748b">Var / Field / FuncSig / 模板实参</text>
  <rect x="624" y="114" width="224" height="42" rx="5" fill="#fff" stroke="#86efac" stroke-width="1.2"/>
  <text x="736" y="132" text-anchor="middle" font-size="13" fill="#1e293b">调用点专项重写 (C1)</text>
  <text x="736" y="149" text-anchor="middle" font-size="11.5" fill="#64748b">printf / to_string / 取模 / constexpr</text>
  <rect x="624" y="166" width="224" height="36" rx="5" fill="#dcfce7" stroke="#4ade80" stroke-width="1.2"/>
  <text x="736" y="189" text-anchor="middle" font-size="12.5" font-weight="700" fill="#166534">输出 .taint.cpp / .h + .dot</text>

  <text x="440" y="246" text-anchor="middle" font-size="13.5" fill="#64748b">所有指针由 Clang ASTContext 统一管理生命周期，分析与重写严格解耦为可插拔 Handler 管线</text>
</svg>
```

- **AST 声明规范化细节（防假污染）**：VarDecl / ParmVarDecl 按 canonical decl 合并，打通头文件 extern 与 .cpp 定义；**FunctionDecl 刻意不规范化**，避免「被调函数体变量 → 规范形参 → 不同调用点实参」形成跨调用点假路径
- **库函数调用隔离**：外部库函数每次调用生成独立 Synth 节点，杜绝不同业务变量经同一库函数代理节点串味

Note:
这一页是面试官考察编译/静态分析深度的核心。重点讲清楚两个反直觉但非常关键的设计细节：
1. 为什么 VarDecl 要 canonicalize 而 FunctionDecl 不 canonicalize？如果不区分，同一个函数的不同调用点会通过 canonical 节点互相污染。
2. 为什么外部库函数每次调用创建独立 Synth 节点，而用户函数共享 FunctionDecl 返回值代理？前者防跨调用点串味，后者让 ReturnStmtCB 能把函数体返回值传回调用点。
按向下箭头可查看 T1–T8 与 C1 的具体改写规则表。

--

## 补充：T1–T8 与 C1 自动重写规则速览

| 规则 | 改写对象 | 改写前 | 改写后 |
| --- | --- | --- | --- |
| **T1** | 局部/全局变量（含 const / * / & / 数组） | const uint64_t& id = u; | const wxuin_t& id = u; |
| **T2** | 结构体 / 类成员字段 | struct User { uint32_t uin; }; | struct User { wxuin_t uin; }; |
| **T3** | 函数形参 | void Process(uint32_t uin); | void Process(wxuin_t uin); |
| **T4** | 函数返回值 | uint64_t GetUin(); | wxuin_t GetUin(); |
| **T5–T8** | 变量/字段/形参/返回值的容器模板实参 | std::vector\<uint32_t\> ids; | std::vector\<wxuin_t\> ids; |
| **C1** | 调用点适配（日志/字符串/取模等） | LOG("uin=%lu", uin); | LOG("uin=%s", uin.to_string().c_str()); |

::: tip TypeLoc 精确替换
基于 Clang TypeLoc 与 TemplateSpecializationTypeLoc 定位目标整型 Token 范围，原样保留 cv 限定符、指针/引用层与注释排版。
:::

---

## 6. 跨编译单元难题：多轮不动点迭代与 AST 缓存

当 file A 污染了共享头文件中的字段 f1，file B 必须把 f1 作为新种子重新传播，才能求出全模块完整闭包：

```svg
<svg viewBox="0 0 880 250" width="880" height="250" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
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

  <!-- Phase 1 -->
  <rect x="16" y="34" width="186" height="78" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="109" y="59" text-anchor="middle" font-size="14" font-weight="700" fill="#1d4ed8">Phase 1 · 初次解析</text>
  <text x="109" y="80" text-anchor="middle" font-size="12" fill="#334155">--no-rewrite 仅分析</text>
  <text x="109" y="99" text-anchor="middle" font-size="12" fill="#2563eb">序列化 Clang AST 落盘</text>

  <line x1="202" y1="73" x2="246" y2="73" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-d3)"/>

  <!-- DB merge -->
  <rect x="252" y="34" width="184" height="78" rx="8" fill="#f8fafc" stroke="#64748b" stroke-width="1.6"/>
  <text x="344" y="59" text-anchor="middle" font-size="14" font-weight="700" fill="#1e293b">汇总 .taint.db</text>
  <text x="344" y="80" text-anchor="middle" font-size="12" fill="#475569">集合 S_new 与 S_prev 比对</text>
  <text x="344" y="99" text-anchor="middle" font-size="11.5" fill="#64748b">四元组 (file, line, col, kind)</text>

  <line x1="436" y1="73" x2="482" y2="73" stroke="#7b1fa2" stroke-width="1.8" marker-end="url(#arr-p3)"/>

  <!-- Convergence diamond-like box -->
  <rect x="488" y="38" width="144" height="70" rx="14" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="560" y="68" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">S_new == S_prev ?</text>
  <text x="560" y="90" text-anchor="middle" font-size="12" fill="#6b21a8">是否收敛到不动点</text>

  <!-- Yes branch -> Final Write -->
  <line x1="632" y1="73" x2="682" y2="73" stroke="#16a34a" stroke-width="1.8" marker-end="url(#arr-g3)"/>
  <text x="656" y="62" text-anchor="middle" font-size="12" font-weight="700" fill="#15803d">是</text>

  <rect x="688" y="34" width="176" height="78" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.8"/>
  <text x="776" y="59" text-anchor="middle" font-size="14" font-weight="700" fill="#15803d">Final Write Phase</text>
  <text x="776" y="80" text-anchor="middle" font-size="12" fill="#166534">一次性生成 .taint.*</text>
  <text x="776" y="99" text-anchor="middle" font-size="11.5" fill="#166534">header-lock 防并发冲突</text>

  <!-- No branch -> Phase 2..N -->
  <path d="M560,108 L560,180 L442,180" fill="none" stroke="#7b1fa2" stroke-width="1.8" stroke-dasharray="6,4" marker-end="url(#arr-p3)"/>
  <text x="502" y="168" text-anchor="middle" font-size="12" font-weight="700" fill="#7b1fa2">否：发现新污点</text>

  <rect x="252" y="144" width="184" height="72" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.6"/>
  <text x="344" y="170" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">Phase 2..N · 增量重跑</text>
  <text x="344" y="191" text-anchor="middle" font-size="12" fill="#334155">直接加载磁盘 AST 缓存</text>
  <text x="344" y="208" text-anchor="middle" font-size="11.5" fill="#6b21a8">注入全量 --seed-db</text>

  <path d="M252,180 L226,180 L226,95 L248,95" fill="none" stroke="#7b1fa2" stroke-width="1.6" stroke-dasharray="6,4" marker-end="url(#arr-p3)"/>

  <text x="440" y="240" text-anchor="middle" font-size="13" fill="#64748b">Phase 2+ 跳过昂贵的 C++ 预处理与语法解析，仅重跑图传播；全量收敛后才落盘改写，消除中间 I/O</text>
</svg>
```

- **AST 磁盘缓存加速**：C++ 仓库最大耗时在头文件预处理与模板解析，Phase 1 持久化 AST 后，后续轮次只换 seed-db 不重解析源码
- **模块级 All-or-Nothing 缓存**：单文件变更可能改变相邻文件的污点闭包，持久化 TaintCache 在模块粒度做整体命中校验，拒绝脏缓存污染不动点结果

Note:
这是整个项目最体现系统工程功底的一页：
1. 单调有限格上的不动点迭代（S_prev ⊆ S_new），保证必然终止；
2. AST 序列化缓存解决了多轮迭代的性能瓶颈；
3. 中间轮次 --no-rewrite，仅最终轮次带 header-lock 写入，避免多进程写共享头文件竞态；
4. 模块级全有或全无缓存策略，体现对缓存一致性边界的严谨思考。
向下箭头可看跨 TU 节点唯一标识设计。

--

## 补充：跨编译单元的节点唯一标识设计

为什么不能直接用变量名或函数名在多个 .taint.db 之间传递种子？

- **同名冲突**：匿名结构体、函数局部变量、重载函数与模板实例化在不同位置会产生完全相同的名字
- **符号链接歧义**：大型构建系统中同一头文件常经不同相对路径或软链被包含

**解决方案**：统一使用 symlink 展开后的四元组（模板实参追加位置索引）：

```text title="SeedDbKey 唯一键"
( real_path(file), presumed_line, presumed_col, Kind [, template_arg_index] )
```

- Kind 枚举区分 Var (T1) / Field (T2) / Param (T3) / Return (T4) / TemplateArg (T5–T8)
- 写入 .taint.db 时按源码绝对路径 MD5 命名文件，JSON 体内原样保留完整路径，避免路径编解码错误

---

## 7. 误报治理与可观测性：Soundness 权衡与真实案例

:::: cols ratio=10:11
::: col
**Sound vs Complete 双模式**

- **默认严格模式（Sound）**：零误报优先，保守跳过不确定模板实例化
- **-t 模板感知模式（Complete）**：覆盖更多模板场景，配合编译检查兜底
- **可组合约束**：--seed-exclude 过滤误命中种子，--block-func-regex 阻断通用工具函数传播

**可观测性工具：uinmf dot**

- 将污点图导出为 Graphviz（PDF / SVG）
- **绿色 = 初始种子**，**浅蓝 = BFS 传播到达**
- 支持 -n 正则仅提取目标变量到最近种子的最短溯源路径
:::
::: col
**真实排障案例：uIndex 被误改为 wxuin_t**

1. **现象**：KV 辅助函数 UpdateHisRcvr(uint64_t ddwUin, uint32_t uIndex) 中，记录索引 uIndex 被误改为 wxuin_t
2. **dot 图秒级定位**：渲染传播图发现 uIndex 为**绿色节点且无任何入边**——说明并非数据流传播导致，而是直接命中了种子规则
3. **根因确认**：默认 --seed-pattern uin 大小写不敏感子串匹配，恰好命中了 **uIn**dex 的前三个字母
4. **精准修复**：在 --seed-exclude 追加 u[A-Z] 排除匈牙利命名无符号前缀（如 uIndex / uInfo），零误伤合法 UIN 变量
:::
::::

Note:
讲一个真实的线上/研发期排障案例最能建立面试官信任：uIndex 误匹配案例同时展示了“工具设计的闭环能力”——正因为我们内置了 uinmf dot 传播图可视化（绿色种子 vs 蓝色传播），团队同学才能在几秒内区分“种子误命中”还是“传播路径串味”，而不用去啃几千行 C++ 源码。

---

## 8. AI 协同范式与复盘方法论

:::: cols ratio=1:1
::: col
**确定性工具 + AI Agent 的最优分工**

- **Uinmc（确定性底座）**：承担 80%+ 机械性类型传播与重写，并输出编译器级结构化诊断（Ground Truth），克服 LLM 上下文受限与幻觉问题
- **AI Agent（长尾攻坚）**：加载内置 Skill（支持 Claude Code / Cursor / CodeBuddy），围绕 JSON 诊断 + 编译验收门禁迭代修复外部接口适配与语义边界
- **工程师**：从繁琐的体力改写中解放，专注架构边界与关键 Diff 审查
:::
::: col
**三点工程复盘**

1. **回到编译器底座**：唯有基于 Clang AST / TypeLoc / SourceManager，才能在宏、模板与复杂修饰符下做到安全重写
2. **图论 + 系统工程结合**：单 TU 交互图 + 跨 TU 不动点 + AST 磁盘缓存 + 头文件并发锁，缺一不可
3. **可观测性决定推广上限**：dot 溯源图、分级统计表与一键复现命令，让跨部门开发者真正敢用、能自查
:::
::::

::: tip 延伸交流方向
欢迎进一步讨论：Clang LibTooling 性能与内存优化 · C++ 模板与宏展开重写边界 · 静态分析与 Coding Agent 协同架构。
:::

Note:
收尾把技术深度升华到“静态分析与 AI Coding 的结合范式”：不是用大模型硬替代编译器，而是用 Clang 静态分析提供确定性重写和精确反馈，让 Agent 在编译门禁护航下解决长尾问题。最后自然引导面试官就编译器工程、系统调度或 AI Agent 协同展开追问。
