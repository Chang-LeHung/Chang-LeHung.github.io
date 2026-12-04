## 项目背景：微信 64 位 UIN 存量升级

:::: cols ratio=1:1
::: col
**什么是 UIN？为什么必须升级？**

- **用户唯一标识**：UIN 是微信体系内标识用户与公众号的核心数字 ID
- **32 位空间逼近上限**：历史长期使用 uint32_t 存储，最大仅 $2^{32} \approx 42.9$ 亿
- **演进约束**：随着用户与业务主体持续增长，全网必须将 UIN 体系平滑升级至 64 位
:::
::: col
**存量 C++ 改造的现实难度**

- **分布极广**：UIN 遍布数千个后台服务的 RPC 接口、结构体、局部变量、模板容器与存储链路
- **历史表达混乱**：int / uint32_t / uint64_t 混用，命名不统一，无法靠关键词简单检索
- **必须灰度兼容**：全网无法停服一刀切，升级期间必须保证零截断、零资损
:::
::::

::: important 核心问题
如何识别海量存量 C++ 代码中所有承载 UIN 语义的程序元素，并在编译阶段强制其一致升级为 64 位？
:::

Note:
开场先把业务背景讲透：左栏交代什么是 UIN 以及 2^32 上限逼近的必然性；右栏点出海量存量 C++ 仓库改造的三大现实约束（分布广、历史类型混乱、只能灰度演进）；底部抛出整场分享要回答的核心问题。

---

## 核心风险：局部升级引发 64→32 位静默截断

仅升级部分服务或字段时，64 位 UIN 流入未升级的 32 位节点，C++ 隐式窄化在编译期常无报错，运行期高 32 位被直接丢弃：

```svg
<svg viewBox="0 0 880 230" width="880" height="230" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-b1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#2563eb"/>
    </marker>
    <marker id="arr-r1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#dc2626"/>
    </marker>
    <marker id="arr-g1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#94a3b8"/>
    </marker>
  </defs>

  <!-- Sender A -->
  <rect x="20" y="64" width="206" height="96" rx="10" fill="#eff6ff" stroke="#2563eb" stroke-width="1.8"/>
  <text x="123" y="92" text-anchor="middle" font-size="15" font-weight="700" fill="#1d4ed8">发起方 A（64 位源）</text>
  <text x="123" y="116" text-anchor="middle" font-size="13" fill="#334155">向目标用户 B 发起转账</text>
  <rect x="36" y="128" width="174" height="22" rx="4" fill="#dbeafe"/>
  <text x="123" y="144" text-anchor="middle" font-size="12" font-weight="700" fill="#1e40af">0x0000_0001_0000_1234</text>

  <line x1="226" y1="112" x2="296" y2="112" stroke="#2563eb" stroke-width="2" marker-end="url(#arr-b1)"/>
  <text x="261" y="100" text-anchor="middle" font-size="12" fill="#2563eb">64 bit</text>

  <!-- Truncation Node -->
  <rect x="302" y="54" width="244" height="116" rx="10" fill="#fef2f2" stroke="#dc2626" stroke-width="2"/>
  <text x="424" y="82" text-anchor="middle" font-size="15" font-weight="700" fill="#b91c1c">未升级的 32 位中间节点</text>
  <rect x="320" y="94" width="208" height="26" rx="4" fill="#fff" stroke="#fca5a5" stroke-width="1.2"/>
  <text x="424" y="112" text-anchor="middle" font-size="12.5" fill="#1e293b">uint32_t uin = req.uin();</text>
  <text x="424" y="140" text-anchor="middle" font-size="12.5" font-weight="700" fill="#dc2626">高位 0x0000_0001 被静默截断</text>
  <text x="424" y="159" text-anchor="middle" font-size="12" fill="#991b1b">剩余低 32 位：0x0000_1234</text>

  <!-- Expected path to B (dashed) -->
  <path d="M546,84 C585,84 590,54 634,54" fill="none" stroke="#94a3b8" stroke-width="1.8" stroke-dasharray="6,4" marker-end="url(#arr-g1)"/>
  <text x="590" y="48" text-anchor="middle" font-size="12" fill="#64748b">预期到达</text>

  <rect x="640" y="18" width="220" height="72" rx="10" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="5,3"/>
  <text x="750" y="45" text-anchor="middle" font-size="14.5" font-weight="700" fill="#475569">目标用户 B（未收款）</text>
  <text x="750" y="69" text-anchor="middle" font-size="12" fill="#64748b">UIN: 0x0000_0001_0000_1234</text>

  <!-- Fault path to C (solid red) -->
  <path d="M546,136 C585,136 590,166 634,166" fill="none" stroke="#dc2626" stroke-width="2.2" marker-end="url(#arr-r1)"/>
  <text x="590" y="182" text-anchor="middle" font-size="12" font-weight="700" fill="#dc2626">实际落入</text>

  <rect x="640" y="130" width="220" height="72" rx="10" fill="#fef2f2" stroke="#dc2626" stroke-width="2"/>
  <text x="750" y="157" text-anchor="middle" font-size="14.5" font-weight="700" fill="#b91c1c">错误账户 C（意外入账！）</text>
  <text x="750" y="181" text-anchor="middle" font-size="12" fill="#991b1b">UIN: 0x0000_0000_0000_1234</text>
</svg>
```

:::: cols ratio=1:1:1
::: col
**静默发生**
C++ 允许 64 位向 32 位整型隐式窄化，常规编译难以拦截。
:::
::: col
**严重后果**
引发用户串号、路由错位乃至资金误入他人账户。
:::
::: col
**防御原则**
绝不能依赖线上暴露，必须将风险前置到**编译期确定性拦截**。
:::
::::

Note:
用这张位宽截断流程图把“为什么不能容忍局部漏改”讲清楚：高 32 位一丢，0x1_0000_1234 直接变成另一个合法老用户的 0x0000_1234，B 没收到钱，C 却入账了。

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
回答“我们是如何通过 Proto 解决的”：用 Proto 注解驱动代码生成，把所有 RPC 接口从裸整型切换为强类型领域对象 wxuin_t，同时线路层仍保持 uint64 兼容。

---

## 为什么还需要静态分析？契约升级引爆调用链

```svg
<svg viewBox="0 0 880 238" width="880" height="238" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-g2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#16a34a"/>
    </marker>
    <marker id="arr-p2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#7b1fa2"/>
    </marker>
    <marker id="arr-r2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#dc2626"/>
    </marker>
  </defs>

  <!-- Left Zone: Proto Scope -->
  <rect x="14" y="14" width="236" height="208" rx="10" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
  <text x="132" y="38" text-anchor="middle" font-size="13.5" font-weight="700" fill="#15803d">Proto 解决范围（接口边界）</text>

  <rect x="32" y="54" width="200" height="54" rx="8" fill="#fff" stroke="#16a34a" stroke-width="1.4"/>
  <text x="132" y="76" text-anchor="middle" font-size="13.5" font-weight="700" fill="#1e293b">服务端 Proto 升级</text>
  <text x="132" y="96" text-anchor="middle" font-size="12" fill="#166534">[(WxUin64Type) = "wxuin_t"]</text>

  <line x1="132" y1="108" x2="132" y2="134" stroke="#16a34a" stroke-width="1.8" marker-end="url(#arr-g2)"/>

  <rect x="32" y="140" width="200" height="62" rx="8" fill="#dcfce7" stroke="#16a34a" stroke-width="1.6"/>
  <text x="132" y="164" text-anchor="middle" font-size="13.5" font-weight="700" fill="#15803d">AutoGen 新 Client 接口</text>
  <text x="132" y="185" text-anchor="middle" font-size="12" fill="#166534">req.uin() → wxuin_t</text>

  <!-- Connector across boundary -->
  <line x1="250" y1="120" x2="310" y2="120" stroke="#7b1fa2" stroke-width="2.2" marker-end="url(#arr-p2)"/>
  <text x="280" y="106" text-anchor="middle" font-size="12" font-weight="700" fill="#7b1fa2">约束传入</text>
  <text x="280" y="138" text-anchor="middle" font-size="11.5" fill="#6b21a8">调用方</text>

  <!-- Right Zone: Uinmc Scope -->
  <rect x="316" y="14" width="550" height="208" rx="10" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8" stroke-dasharray="6,4"/>
  <text x="591" y="38" text-anchor="middle" font-size="13.5" font-weight="700" fill="#7b1fa2">Uinmc 接力范围（调用方业务内部 · 跨文件传播）</text>

  <!-- Column 1 inside caller: entry var -->
  <rect x="336" y="90" width="136" height="60" rx="8" fill="#fef2f2" stroke="#dc2626" stroke-width="1.6"/>
  <text x="404" y="114" text-anchor="middle" font-size="13" font-weight="700" fill="#b91c1c">业务入口变量</text>
  <text x="404" y="134" text-anchor="middle" font-size="11.5" fill="#991b1b">uint32_t u = ...</text>

  <!-- Branch arrows to middle column -->
  <path d="M472,110 C494,110 494,76 516,76" fill="none" stroke="#dc2626" stroke-width="1.6" marker-end="url(#arr-r2)"/>
  <path d="M472,120 L516,120" fill="none" stroke="#dc2626" stroke-width="1.6" marker-end="url(#arr-r2)"/>
  <path d="M472,130 C494,130 494,166 516,166" fill="none" stroke="#dc2626" stroke-width="1.6" marker-end="url(#arr-r2)"/>

  <!-- Column 2 inside caller: 3 propagation targets -->
  <rect x="522" y="54" width="154" height="42" rx="7" fill="#fff" stroke="#dc2626" stroke-width="1.4"/>
  <text x="599" y="72" text-anchor="middle" font-size="12.5" font-weight="700" fill="#1e293b">深层函数与结构体</text>
  <text x="599" y="88" text-anchor="middle" font-size="11" fill="#64748b">struct User { uint32_t }</text>

  <rect x="522" y="102" width="154" height="42" rx="7" fill="#fff" stroke="#dc2626" stroke-width="1.4"/>
  <text x="599" y="120" text-anchor="middle" font-size="12.5" font-weight="700" fill="#1e293b">STL 模板容器</text>
  <text x="599" y="136" text-anchor="middle" font-size="11" fill="#64748b">vector&lt;uint32_t&gt; ids</text>

  <rect x="522" y="150" width="154" height="42" rx="7" fill="#fff" stroke="#dc2626" stroke-width="1.4"/>
  <text x="599" y="168" text-anchor="middle" font-size="12.5" font-weight="700" fill="#1e293b">日志与下游边界</text>
  <text x="599" y="184" text-anchor="middle" font-size="11" fill="#64748b">LOG("%u") / to_string</text>

  <!-- Branch arrows to Cross-TU column -->
  <path d="M676,75 C696,75 696,108 714,108" fill="none" stroke="#7b1fa2" stroke-width="1.5" marker-end="url(#arr-p2)"/>
  <path d="M676,123 L714,123" fill="none" stroke="#7b1fa2" stroke-width="1.5" marker-end="url(#arr-p2)"/>
  <path d="M676,171 C696,171 696,138 714,138" fill="none" stroke="#7b1fa2" stroke-width="1.5" marker-end="url(#arr-p2)"/>

  <!-- Column 3 inside caller: Cross-TU -->
  <rect x="720" y="72" width="128" height="102" rx="8" fill="#f3e8ff" stroke="#7b1fa2" stroke-width="1.6"/>
  <text x="784" y="96" text-anchor="middle" font-size="13" font-weight="700" fill="#6b21a8">跨文件传播</text>
  <rect x="734" y="106" width="100" height="22" rx="4" fill="#fff" stroke="#c084fc" stroke-width="1.1"/>
  <text x="784" y="121" text-anchor="middle" font-size="11" fill="#475569">shared.h</text>
  <text x="784" y="144" text-anchor="middle" font-size="11" fill="#7b1fa2">↕</text>
  <rect x="734" y="148" width="100" height="20" rx="4" fill="#fff" stroke="#c084fc" stroke-width="1.1"/>
  <text x="784" y="162" text-anchor="middle" font-size="11" fill="#475569">A.cpp · B.cpp</text>
</svg>
```

:::: cols ratio=1:1:1
::: col
**深层调用链与模板**
Proto 只卡住入口，业务内部仍充斥 uint32_t 变量、结构体与 vector\<uint32_t\>。
:::
::: col
**跨头文件多 TU 耦合**
一个共享 .h 牵连数十个 .cpp，单文件视角极易漏改或改坏签名。
:::
::: col
**海量存量人工改不动**
需要编译器级工具自动**查出全部违规（uinmc）**并**整条链自动改写（uinmf）**。
:::
::::

Note:
这一页承上启下，解释为什么有了 Proto 注解还必须做 Uinmc：Proto 只解决了服务间契约入口，调用方内部海量深层变量、模板容器和跨头文件传播，必须由 Clang/LLVM 静态分析与自动重写接力完成。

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
进入“我们如何做的”之前，先用 10 行左右对称的真实对比代码展示效果：查得准（R15 命名 + R3 窄化），改得全（T1/T3/T5 同步重写且原样保留格式）。

---

## 总体架构：共享污点闭包驱动检查与修复

```svg
<svg viewBox="0 0 880 285" width="880" height="285" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-s3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#475569"/>
    </marker>
    <marker id="arr-p3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#7b1fa2"/>
    </marker>
    <marker id="arr-r3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#dc2626"/>
    </marker>
  </defs>

  <!-- Input -->
  <rect x="14" y="24" width="112" height="148" rx="8" fill="#f8fafc" stroke="#475569" stroke-width="1.6"/>
  <text x="70" y="48" text-anchor="middle" font-size="14" font-weight="700" fill="#1e293b">Input</text>
  <rect x="26" y="60" width="88" height="26" rx="5" fill="#fff" stroke="#94a3b8" stroke-width="1.2"/>
  <text x="70" y="77" text-anchor="middle" font-size="12" fill="#334155">C++ 源码</text>
  <rect x="26" y="94" width="88" height="26" rx="5" fill="#fff" stroke="#94a3b8" stroke-width="1.2"/>
  <text x="70" y="111" text-anchor="middle" font-size="12" fill="#334155">Proto 契约</text>
  <rect x="26" y="128" width="88" height="26" rx="5" fill="#fff" stroke="#94a3b8" stroke-width="1.2"/>
  <text x="70" y="145" text-anchor="middle" font-size="11" fill="#334155">compile_db</text>

  <line x1="126" y1="98" x2="150" y2="98" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s3)"/>

  <!-- Clang Frontend -->
  <rect x="156" y="24" width="114" height="148" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="213" y="48" text-anchor="middle" font-size="14" font-weight="700" fill="#1d4ed8">Clang 前端</text>
  <rect x="168" y="60" width="90" height="26" rx="5" fill="#fff" stroke="#93c5fd" stroke-width="1.2"/>
  <text x="213" y="77" text-anchor="middle" font-size="12" fill="#1e293b">AST / TypeLoc</text>
  <rect x="168" y="94" width="90" height="26" rx="5" fill="#fff" stroke="#93c5fd" stroke-width="1.2"/>
  <text x="213" y="111" text-anchor="middle" font-size="12" fill="#1e293b">AST Matchers</text>
  <rect x="168" y="128" width="90" height="26" rx="5" fill="#fff" stroke="#93c5fd" stroke-width="1.2"/>
  <text x="213" y="145" text-anchor="middle" font-size="11.5" fill="#1e293b">SourceMgr</text>

  <line x1="270" y1="98" x2="294" y2="98" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s3)"/>

  <!-- Analysis Core: Shared Taint Closure Graph -->
  <rect x="300" y="16" width="276" height="164" rx="10" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.8"/>
  <text x="438" y="39" text-anchor="middle" font-size="14" font-weight="700" fill="#15803d">Analysis Core · 共享污点闭包图</text>

  <!-- Graph edges -->
  <line x1="358" y1="84" x2="404" y2="68" stroke="#2563eb" stroke-width="1.5"/>
  <line x1="358" y1="84" x2="404" y2="102" stroke="#2563eb" stroke-width="1.5"/>
  <line x1="448" y1="68" x2="500" y2="84" stroke="#dc2626" stroke-width="1.6"/>
  <line x1="448" y1="102" x2="500" y2="84" stroke="#dc2626" stroke-width="1.6"/>

  <!-- Graph nodes -->
  <rect x="314" y="68" width="66" height="32" rx="16" fill="#dcfce7" stroke="#16a34a" stroke-width="1.5"/>
  <text x="347" y="88" text-anchor="middle" font-size="11.5" font-weight="700" fill="#166534">wxuin_t</text>

  <rect x="404" y="54" width="64" height="26" rx="13" fill="#dbeafe" stroke="#2563eb" stroke-width="1.4"/>
  <text x="436" y="71" text-anchor="middle" font-size="11" fill="#1e40af">local/vec</text>

  <rect x="404" y="90" width="64" height="26" rx="13" fill="#dbeafe" stroke="#2563eb" stroke-width="1.4"/>
  <text x="436" y="107" text-anchor="middle" font-size="11" fill="#1e40af">field/arg</text>

  <rect x="498" y="68" width="66" height="32" rx="16" fill="#fee2e2" stroke="#dc2626" stroke-width="1.5"/>
  <text x="531" y="88" text-anchor="middle" font-size="11.5" font-weight="700" fill="#b91c1c">uint32_t</text>

  <!-- Isolated normal nodes -->
  <rect x="316" y="132" width="244" height="34" rx="6" fill="#fff" stroke="#cbd5e1" stroke-dasharray="4,3"/>
  <text x="438" y="153" text-anchor="middle" font-size="11.5" fill="#64748b">普通变量（retry / trace / log）无边隔离</text>

  <!-- Split to Diagnose & Rewrite -->
  <path d="M576,74 L608,74" fill="none" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s3)"/>
  <path d="M576,130 L608,130" fill="none" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-s3)"/>

  <!-- Diagnose uinmc -->
  <rect x="614" y="24" width="252" height="68" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.6"/>
  <text x="740" y="47" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">Diagnose（uinmc）</text>
  <text x="740" y="67" text-anchor="middle" font-size="12" fill="#475569">R1–R17 规则 · JSON 诊断 · Proto 依赖</text>

  <!-- Rewrite uinmf -->
  <rect x="614" y="104" width="252" height="68" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
  <text x="740" y="127" text-anchor="middle" font-size="14" font-weight="700" fill="#15803d">Rewrite（uinmf）</text>
  <text x="740" y="147" text-anchor="middle" font-size="12" fill="#166534">T1–T8 / C1 自动重写 · .taint.db · DOT 图</text>

  <!-- Bottom: Cache + Fixed-Point Loop -->
  <rect x="14" y="204" width="388" height="62" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.5"/>
  <text x="208" y="227" text-anchor="middle" font-size="13.5" font-weight="700" fill="#1d4ed8">Python 编排与多级缓存</text>
  <text x="208" y="249" text-anchor="middle" font-size="12" fill="#334155">多进程调度 · uinmcd HTTP 缓存 · 持久化 TaintCache &amp; AST 缓存</text>

  <rect x="422" y="204" width="444" height="62" rx="8" fill="#fef2f2" stroke="#dc2626" stroke-width="1.5"/>
  <text x="644" y="227" text-anchor="middle" font-size="13.5" font-weight="700" fill="#b91c1c">跨 TU 全局不动点闭环（Global Fixed-Point）</text>
  <text x="644" y="249" text-anchor="middle" font-size="12" fill="#7f1d1d">seed-db 汇总 → 增量重跑 → 收敛后 HeaderLock 一次性落盘</text>

  <line x1="208" y1="204" x2="208" y2="176" stroke="#2563eb" stroke-width="1.4" stroke-dasharray="4,3"/>
  <line x1="644" y1="204" x2="644" y2="176" stroke="#dc2626" stroke-width="1.4" stroke-dasharray="4,3"/>
</svg>
```

- **关注点分离**：C++ 双引擎静态链接 LLVM/Clang 保证编译器级语义精度；Python 层负责多进程调度、Proto 依赖追踪、跨 TU 不动点与缓存服务

Note:
一页全矢量展示完整架构：前端 Clang 解析 → Analysis Core 构建共享污点闭包图 → 分别驱动 uinmc 诊断（R1–R17）和 uinmf 重写（T1–T8 / C1），底座由多级缓存与跨 TU 不动点闭环支撑。按向下箭头可看规则速查表。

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

```svg
<svg viewBox="0 0 880 185" width="880" height="185" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-s4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#475569"/>
    </marker>
    <marker id="arr-r4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#dc2626"/>
    </marker>
  </defs>

  <!-- 5 stages -->
  <rect x="16" y="22" width="144" height="78" rx="10" fill="#eff6ff" stroke="#2563eb" stroke-width="1.8"/>
  <text x="88" y="51" text-anchor="middle" font-size="14.5" font-weight="700" fill="#1d4ed8">AI Agent</text>
  <text x="88" y="73" text-anchor="middle" font-size="12" fill="#334155">拆解任务与边界</text>
  <text x="88" y="120" text-anchor="middle" font-size="11.5" font-weight="700" fill="#2563eb">scope</text>

  <line x1="160" y1="61" x2="188" y2="61" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s4)"/>

  <rect x="194" y="22" width="144" height="78" rx="10" fill="#fff7ed" stroke="#ea580c" stroke-width="1.8"/>
  <text x="266" y="51" text-anchor="middle" font-size="14.5" font-weight="700" fill="#c2410c">fix-uin Skill</text>
  <text x="266" y="73" text-anchor="middle" font-size="12" fill="#334155">注入规则与迁移模式</text>
  <text x="266" y="120" text-anchor="middle" font-size="11.5" font-weight="700" fill="#ea580c">rules</text>

  <line x1="338" y1="61" x2="366" y2="61" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s4)"/>

  <rect x="372" y="22" width="144" height="78" rx="10" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.8"/>
  <text x="444" y="51" text-anchor="middle" font-size="14.5" font-weight="700" fill="#15803d">uinmf 重写</text>
  <text x="444" y="73" text-anchor="middle" font-size="12" fill="#334155">确定性批量改写</text>
  <text x="444" y="120" text-anchor="middle" font-size="11.5" font-weight="700" fill="#16a34a">patch</text>

  <line x1="516" y1="61" x2="544" y2="61" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s4)"/>

  <rect x="550" y="22" width="144" height="78" rx="10" fill="#eff6ff" stroke="#2563eb" stroke-width="1.8"/>
  <text x="622" y="51" text-anchor="middle" font-size="14.5" font-weight="700" fill="#1d4ed8">真实构建/测试</text>
  <text x="622" y="73" text-anchor="middle" font-size="12" fill="#334155">编译与单测验收</text>
  <text x="622" y="120" text-anchor="middle" font-size="11.5" font-weight="700" fill="#2563eb">verify</text>

  <line x1="694" y1="61" x2="722" y2="61" stroke="#475569" stroke-width="1.8" marker-end="url(#arr-s4)"/>

  <rect x="728" y="22" width="136" height="78" rx="10" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="796" y="51" text-anchor="middle" font-size="14.5" font-weight="700" fill="#7b1fa2">uinmc 诊断</text>
  <text x="796" y="73" text-anchor="middle" font-size="12" fill="#334155">JSON 残余违规</text>
  <text x="796" y="120" text-anchor="middle" font-size="11.5" font-weight="700" fill="#7b1fa2">diagnose</text>

  <!-- Feedback loop -->
  <path d="M796,128 L796,158 L88,158 L88,132" fill="none" stroke="#dc2626" stroke-width="1.8" marker-end="url(#arr-r4)"/>
  <text x="442" y="176" text-anchor="middle" font-size="12.5" font-weight="700" fill="#b91c1c">未清零则携结构化诊断继续迭代，直到编译通过且 uinmc 零报错</text>
</svg>
```

:::: cols ratio=1:1:1
::: col
**Knowledge · 领域知识**
通过 fix-uin Skill 注入 64 位生成规则与典型迁移模式。
:::
::: col
**Tools · 确定性接口**
uinc 静态诊断、uinmf 自动重写、真实构建与 diff 对比。
:::
::: col
**Guardrails · 验收门禁**
真实编译 + uinc 零报错为停止条件，连续失败即终止。
:::
::::

::: tip 落地与认可
发起人 & 作者 · 获 **支付之星 / AI Coding 之星** · 已广泛落地 WXG 及微信多部门，成为 64 位 UIN 存量升级核心工具链。
:::

Note:
最后升华到 Harness Engineering = 工具 + Skill + 反馈 + 验收：确定性编译器工具承担主体迁移并提供 Ground Truth，AI Agent 在编译门禁护航下收口长尾边界，开发者聚焦 Diff Review；最后亮出落地成果。
