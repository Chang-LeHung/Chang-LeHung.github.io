## 1. 结论先行：背景与核心收益

:::: cols ratio=11:10
::: col
**业务背景**

- 微信后台 svrkit 使用 colib 执行用户态协作式协程
- 单次请求常多次等待下游 RPC 或锁，高频经过底层切换汇编 coctx_swap
- 原版 x86-64 实现每次切换都冗余保存并恢复 6 个 **caller-saved** 寄存器

**优化方案**

- 依据 Linux x86-64 **System V AMD64 ABI**，删去多余寄存器读写
- 合并 rsp 保存指令，同步精简自动销毁路径 coctx_swap2
:::
::: col
| 指标 | 优化前 | 优化后 | 变化 |
| --- | ---: | ---: | ---: |
| 汇编指令数（含 ret） | 28 | 17 | **-39%** |
| 内存写 / 读次数 | 13 / 13 | 7 / 9 | **-46% / -31%** |
| 纯切换 (GCC 7.5) | 10.68 ns | 9.53 ns | **-10.8%** |
| 纯切换 (Clang 23) | 10.31 ns | 9.19 ns | **-11.0%** |
| co_resume / co_yield | ~52 ns | ~50 ns | **-3.2%** |
:::
::::

::: tip 规模化收益
推动微信后台业务整体吞吐量提升约 **0.8%**，在全网集群规模下折合每年直接节省**数万 CPU 核心**（千万级算力成本）。
:::

Note:
面试开场 30 秒先亮结论（STAR 的 S + R）：我在微信后台基础库 colib 做过一次底层汇编优化。背景是 svrkit 业务请求频繁在 RPC/锁等待时切换协程，我定位到 x86-64 的 coctx_swap 冗余保存了 6 个 caller-saved 寄存器，依据 System V AMD64 ABI 精简后，指令从 28 条降到 17 条，纯切换降约 11%，公开接口降约 3%。下面按“热路径链路 → 切换机制 → 问题定位 → ABI 依据 → 工程细节 → 压测归因”展开。

---

## 2. 问题从哪来：一次请求的协程切换链路

svrkit 预创建工作协程池复用处理请求；业务按同步方式写 RPC，底层由 syscall hook 触发用户态切换：

```svg
<svg viewBox="0 0 880 265" width="880" height="265" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-dark" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#475569"/>
    </marker>
    <marker id="arr-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#7b1fa2"/>
    </marker>
  </defs>

  <!-- Row 1: Main path -->
  <rect x="16" y="42" width="144" height="54" rx="10" fill="#f8fafc" stroke="#64748b" stroke-width="1.6"/>
  <text x="88" y="65" text-anchor="middle" font-size="16" fill="#1e293b">空闲工作协程池</text>
  <text x="88" y="85" text-anchor="middle" font-size="13" fill="#64748b">预创建 N 个复用</text>

  <line x1="160" y1="69" x2="226" y2="69" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-dark)"/>
  <text x="193" y="58" text-anchor="middle" font-size="13" fill="#475569">取请求</text>

  <rect x="230" y="42" width="166" height="54" rx="6" fill="#f8fafc" stroke="#64748b" stroke-width="1.6"/>
  <text x="313" y="65" text-anchor="middle" font-size="16" fill="#1e293b">执行业务逻辑</text>
  <text x="313" y="85" text-anchor="middle" font-size="13" fill="#64748b">同步发起下游 RPC</text>

  <line x1="396" y1="69" x2="480" y2="69" stroke="#7b1fa2" stroke-width="2" marker-end="url(#arr-accent)"/>
  <text x="438" y="56" text-anchor="middle" font-size="13" font-weight="700" fill="#7b1fa2">hook 挂起</text>

  <rect x="484" y="42" width="168" height="54" rx="6" fill="#faf5ff" stroke="#7b1fa2" stroke-width="2"/>
  <text x="568" y="65" text-anchor="middle" font-size="16" font-weight="700" fill="#7b1fa2">coctx_swap</text>
  <text x="568" y="85" text-anchor="middle" font-size="13" fill="#6b21a8">高频热路径（用户态）</text>

  <line x1="652" y1="69" x2="714" y2="69" stroke="#475569" stroke-width="1.6" marker-end="url(#arr-dark)"/>
  <text x="683" y="58" text-anchor="middle" font-size="13" fill="#475569">切回</text>

  <rect x="718" y="42" width="146" height="54" rx="10" fill="#f8fafc" stroke="#64748b" stroke-width="1.6"/>
  <text x="791" y="65" text-anchor="middle" font-size="16" fill="#1e293b">事件循环</text>
  <text x="791" y="85" text-anchor="middle" font-size="13" fill="#64748b">调度其他协程</text>

  <!-- Row 2: Resume path (right to left, cleanly below Row 1) -->
  <path d="M791,96 L791,172 L658,172" fill="none" stroke="#475569" stroke-width="1.6" stroke-dasharray="6,4" marker-end="url(#arr-dark)"/>
  <text x="726" y="160" text-anchor="middle" font-size="13" fill="#475569">epoll fd 就绪</text>

  <rect x="484" y="145" width="168" height="54" rx="6" fill="#faf5ff" stroke="#7b1fa2" stroke-width="2"/>
  <text x="568" y="168" text-anchor="middle" font-size="16" font-weight="700" fill="#7b1fa2">co_resume</text>
  <text x="568" y="188" text-anchor="middle" font-size="13" fill="#6b21a8">再次经过 coctx_swap</text>

  <path d="M484,172 L313,172 L313,100" fill="none" stroke="#7b1fa2" stroke-width="2" stroke-dasharray="6,4" marker-end="url(#arr-accent)"/>
  <text x="398" y="160" text-anchor="middle" font-size="13" font-weight="700" fill="#7b1fa2">恢复同一协程继续执行</text>

  <!-- Return to idle pool (top arc, cleanly above Row 1) -->
  <path d="M313,42 L313,16 L88,16 L88,38" fill="none" stroke="#475569" stroke-width="1.5" marker-end="url(#arr-dark)"/>
  <text x="200" y="12" text-anchor="middle" font-size="13" fill="#475569">请求结束，归还空闲队列</text>

  <!-- Footer caption inside SVG -->
  <text x="440" y="236" text-anchor="middle" font-size="14" fill="#64748b">单次请求每等待一次下游 RPC / 锁，就发生至少 2 次 coctx_swap（挂起 + 恢复），且不陷入内核</text>
</svg>
```

- **高频热路径**：业务一次请求往往串行/并发访问多次下游 RPC、缓存与存储，coctx_swap 是全进程调用最密集的底层函数之一
- **工作池复用**：等待 I/O 的协程仍占用池内名额并保留完整调用栈，线程只负责切换去运行其他就绪协程

Note:
这张图建立优化动机：为什么只改二十几条汇编也有价值？因为每个请求可能串行/并发访问多个下游 RPC、缓存、DB，每次阻塞等待都要挂起和恢复一次，coctx_swap 是全进程最高频的公共底座。如果面试官追问有栈/无栈、各语言对比或 colib 数据结构，按向下箭头展开补充页。

--

## 补充：有栈 vs 无栈，对称 vs 非对称

| 维度 | 有栈（colib / Go） | 无栈（C++20 / Rust） |
| --- | --- | --- |
| 执行现场 | 独立或共享调用栈 + 寄存器 | 编译器状态机 + 帧对象 |
| 挂起深度 | **任意调用深度**，可 hook 系统调用 | 需沿调用链逐层 await |
| 切换方式 | 底层汇编换 rsp 与寄存器 | 再次调用状态机函数跳转 |
| 内存开销 | 独立栈（默认 128 KB）或共享栈 | 仅存必要状态，更轻量 |

- **非对称**：yield 只能回到 resume 它的调用方（colib、Lua）
- **对称**：任意协程可直接交出控制权（如 boost.context）

::: tip 为什么微信后台选择有栈协程？
存量 C++ 同步业务代码体量巨大，有栈协程配合 syscall hook 可在任意调用深度无侵入挂起，避免 async / await 沿整条调用链层层传染。
:::

Note:
面试常问点：为什么微信后台用有栈协程而不是 C++20 无栈协程？历史存量同步代码多，通过 syscall hook 可以无侵入接入，不需要在调用链上层层传播 async/await。

--

## 补充：各语言与库的协程实现

| 语言 / 库 | 类型 | 实现要点 |
| --- | --- | --- |
| Go goroutine | 有栈 | 可增长小栈；协作让出走 gogo / mcall，1.14+ 信号异步抢占需保存全部寄存器 |
| Java 21 虚拟线程 | 有栈 | 基于 Continuation，挂起时将栈帧拷到堆上 stack chunk |
| Lua coroutine | 有栈（VM） | 独立 lua_State 与 Lua 栈，切换在解释器内部完成 |
| C++20 / Rust / Kotlin | 无栈 | 编译器生成状态机与帧对象，由执行器 poll / Continuation 推进 |
| Python | 两类都有 | async def 无栈；greenlet 通过拷贝 C 栈片段实现有栈切换 |
| C/C++ 库 | 有栈 | ucontext（调 sigprocmask 进内核，慢）、boost.context、libco / colib |

Note:
特别强调两点：ucontext 慢在 sigprocmask 系统调用；Go 1.14+ 异步抢占路径与协作路径保存寄存器的差异，正好呼应后面的 ABI 边界条件。

--

## 补充：colib 核心结构与 co_resume 流程

:::: cols ratio=11:10
::: col
```c title="co_routine.cpp（简化）"
void co_resume(stCoRoutine_t* co) {
  auto* env = g_local_env;
  auto* curr = env->pCallStack[env->iCallStackSize - 1];
  if (!co->cStart) {
    coctx_make(&co->ctx,
               (coctx_pfn_t)CoRoutineFunc, co, 0);
    co->cStart = 1;
    co->ctx.pco = co;
  }
  env->pCallStack[env->iCallStackSize++] = co;
  co_swap_wrapper(curr, co, env);
}
```

- stCoRoutine_t 管理入口、状态与栈内存
- coctx_t 仅存 regs[14]、pco 与栈边界（不存栈内容）
- pCallStack 记录谁唤醒了谁，不是 CPU 调用栈
:::
::: col
| regs[14] 槽位（偏移） | 寄存器 | 角色 |
| --- | --- | --- |
| regs[0..3] (0..24) | r15–r12 | callee-saved |
| regs[4..5] (32..40) | r9, r8 | caller-saved（冗余） |
| regs[6] (48) | rbp | callee-saved |
| regs[7..8] (56..64) | rdi, rsi | 首次启动传参 |
| regs[9] (72) | ret | 历史遗留槽位 |
| regs[10..11] (80..88) | rdx, rcx | caller-saved（冗余） |
| regs[12] (96) | rbx | callee-saved |
| regs[13] (104) | rsp | 栈指针 |
:::
::::

---

## 3. 底层机制：一次切换到底做了什么？

按 SysV 调用约定，进入 coctx_swap(cur, next) 时 rdi = cur、rsi = next，当前返回地址已压在栈顶：

```svg
<svg viewBox="0 0 880 280" width="880" height="280" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <defs>
    <marker id="arr-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#2563eb"/>
    </marker>
    <marker id="arr-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M0,1 L9,5 L0,9 Z" fill="#7b1fa2"/>
    </marker>
  </defs>

  <!-- Left: cur coroutine -->
  <rect x="16" y="16" width="245" height="240" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.5"/>
  <text x="138" y="42" text-anchor="middle" font-size="16" font-weight="700" fill="#1e293b">当前协程 cur（挂起）</text>

  <rect x="34" y="58" width="209" height="72" rx="6" fill="#fff" stroke="#64748b" stroke-width="1.4"/>
  <text x="138" y="82" text-anchor="middle" font-size="14" font-weight="700" fill="#334155">cur-&gt;regs[14]</text>
  <text x="138" y="104" text-anchor="middle" font-size="13" fill="#64748b">保存 rsp + callee-saved</text>

  <rect x="34" y="148" width="209" height="90" rx="6" fill="#fff" stroke="#64748b" stroke-width="1.4"/>
  <text x="138" y="172" text-anchor="middle" font-size="14" font-weight="700" fill="#334155">cur 独立栈</text>
  <rect x="48" y="184" width="181" height="24" rx="4" fill="#e2e8f0"/>
  <text x="138" y="201" text-anchor="middle" font-size="12" fill="#1e293b">call 压入的返回地址 ← rsp</text>
  <text x="138" y="228" text-anchor="middle" font-size="12" fill="#64748b">局部变量与完整调用链</text>

  <!-- Center: CPU 3 steps -->
  <rect x="315" y="24" width="250" height="58" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="440" y="49" text-anchor="middle" font-size="15" font-weight="700" fill="#1d4ed8">① 保存当前寄存器与 rsp</text>
  <text x="440" y="69" text-anchor="middle" font-size="13" fill="#3b82f6">写入 rdi（cur-&gt;regs）</text>

  <line x1="440" y1="82" x2="440" y2="108" stroke="#2563eb" stroke-width="1.8" marker-end="url(#arr-b)"/>

  <rect x="315" y="112" width="250" height="58" rx="8" fill="#faf5ff" stroke="#7b1fa2" stroke-width="1.8"/>
  <text x="440" y="137" text-anchor="middle" font-size="15" font-weight="700" fill="#7b1fa2">② 恢复寄存器并切换 rsp</text>
  <text x="440" y="157" text-anchor="middle" font-size="13" fill="#6b21a8">从 rsi（next-&gt;regs）加载</text>

  <line x1="440" y1="170" x2="440" y2="196" stroke="#7b1fa2" stroke-width="1.8" marker-end="url(#arr-p)"/>

  <rect x="315" y="200" width="250" height="56" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
  <text x="440" y="224" text-anchor="middle" font-size="15" font-weight="700" fill="#15803d">③ 执行 ret 跳转</text>
  <text x="440" y="244" text-anchor="middle" font-size="13" fill="#166534">从 next 栈顶弹出返回地址</text>

  <!-- Right: next coroutine -->
  <rect x="619" y="16" width="245" height="240" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.5"/>
  <text x="741" y="42" text-anchor="middle" font-size="16" font-weight="700" fill="#1e293b">目标协程 next（恢复）</text>

  <rect x="637" y="58" width="209" height="72" rx="6" fill="#fff" stroke="#7b1fa2" stroke-width="1.4"/>
  <text x="741" y="82" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">next-&gt;regs[14]</text>
  <text x="741" y="104" text-anchor="middle" font-size="13" fill="#64748b">含 rsp + 首次入口 rdi / rsi</text>

  <rect x="637" y="148" width="209" height="90" rx="6" fill="#fff" stroke="#7b1fa2" stroke-width="1.4"/>
  <text x="741" y="172" text-anchor="middle" font-size="14" font-weight="700" fill="#7b1fa2">next 独立栈</text>
  <rect x="651" y="184" width="181" height="24" rx="4" fill="#f3e8ff"/>
  <text x="741" y="201" text-anchor="middle" font-size="12" fill="#581c87">上次返回地址 / pfn ← rsp</text>
  <text x="741" y="228" text-anchor="middle" font-size="12" fill="#64748b">无需显式保存 rip</text>

  <!-- Connecting arrows drawn on top -->
  <line x1="315" y1="53" x2="249" y2="90" stroke="#2563eb" stroke-width="1.6" marker-end="url(#arr-b)"/>
  <line x1="635" y1="90" x2="571" y2="136" stroke="#7b1fa2" stroke-width="1.6" marker-end="url(#arr-p)"/>
  <line x1="565" y1="228" x2="633" y2="198" stroke="#7b1fa2" stroke-width="1.6" stroke-dasharray="5,3" marker-end="url(#arr-p)"/>
</svg>
```

- **首次启动**：coctx_make 将入口地址 pfn 写入 16 字节对齐的新栈顶，ret 弹出后 rsp ≡ 8 (mod 16) 正好满足 ABI

Note:
讲清楚为什么不需要显式保存 rip：返回地址在栈顶，换完 rsp 执行 ret 就自然回到上次 yield 后的下一条指令；首次运行则是 coctx_make 预先在栈顶伪造了这个返回地址。按向下箭头可看 coctx_make 与 coctx_swap2 的源码。

--

## 补充：coctx_make 与 coctx_swap2

```c title="coctx.cpp"
int coctx_make(coctx_t *ctx, coctx_pfn_t pfn, const void *s, const void *s1) {
  char *sp = ctx->ss_sp + ctx->ss_size - sizeof(void *);
  sp = (char *)((unsigned long)sp & -16LL);     // 16 字节对齐
  memset(sp + sizeof(void *), 0, sizeof(void *));
  memset(ctx->regs, 0, sizeof(ctx->regs));
  *(void **)sp = (void *)pfn;                   // 入口地址作返回地址
  ctx->regs[kRSP] = sp;
  ctx->regs[kRETAddr] = (char *)pfn;
  ctx->regs[kRDI] = (char *)s;                  // arg1
  ctx->regs[kRSI] = (char *)s1;                 // arg2
  return 0;
}
```

- **栈顶对齐与回溯终止**：sp 向下 16 字节对齐，ret 弹出 pfn 后 rsp ≡ 8 (mod 16) 满足 SysV ABI；栈顶清零确保栈回溯在此自然停止
- **coctx_swap2 安全释放**：协程结束需自动释放时，不能在自身栈上释放自身，因此先切到目标栈再调 co_free_inner，随后恢复目标现场

---

## 4. 问题定位：原版 28 条指令里的冗余读写

:::: cols ratio=1:1
::: col
```asm title="优化前：保存 cur（14 条）"
leaq (%rsp), %rax     # 可合并
movq %rax, 104(%rdi)  # rsp
movq %rbx, 96(%rdi)
movq %rcx, 88(%rdi)   # ✗ caller
movq %rdx, 80(%rdi)   # ✗ caller
movq %rsi, 64(%rdi)   # ✗ caller
movq %rdi, 56(%rdi)   # ✗ caller
movq %rbp, 48(%rdi)
movq %r8,  40(%rdi)   # ✗ caller
movq %r9,  32(%rdi)   # ✗ caller
movq %r12, 24(%rdi)
movq %r13, 16(%rdi)
movq %r14, 8(%rdi)
movq %r15, (%rdi)
```
:::
::: col
```asm title="优化前：恢复 next（14 条）"
movq 48(%rsi), %rbp
movq 104(%rsi), %rsp
movq (%rsi), %r15
movq 8(%rsi), %r14
movq 16(%rsi), %r13
movq 24(%rsi), %r12
movq 32(%rsi), %r9    # ✗ caller
movq 40(%rsi), %r8    # ✗ caller
movq 56(%rsi), %rdi   # 保留: arg1
movq 80(%rsi), %rdx   # ✗ caller
movq 88(%rsi), %rcx   # ✗ caller
movq 96(%rsi), %rbx
movq 64(%rsi), %rsi   # 保留: arg2
ret
```
:::
::::

::: note 优化空间汇总
原版共 **28 条**指令（13 次内存写 + 13 次内存读）；其中 **6 写 + 4 读**为冗余 caller-saved 寄存器，外加 leaq (%rsp), %rax 可直接合并为 movq %rsp, 104(%rdi)，共可精简 **11 条指令（-39%）**。
:::

Note:
读汇编时发现：保存阶段多写了 6 个 caller-saved 寄存器，恢复阶段多读了 4 个 caller-saved 寄存器，外加 leaq (%rsp), %rax 可以直接合并为 movq %rsp, 104(%rdi)——一共 11 条冗余指令。

---

## 5. 理论依据：System V AMD64 ABI 与边界

| 类别 | 寄存器 | ABI 约定 | 协作切换处理 |
| --- | --- | --- | --- |
| **caller-saved** | rax, rcx, rdx, rsi, rdi, r8–r11, xmm0–xmm15 | 被调函数可修改；调用方自保 | **无需保存** |
| **callee-saved** | rbx, rbp, r12–r15 | 返回前必须原样恢复 | **必须保存/恢复** |
| **栈指针** | rsp | 指向当前函数调用栈顶 | **显式保存/恢复** |

- 对编译器而言，coctx_swap() 就是普通函数调用，调用后仍需使用的变量已存入 callee-saved 或栈上

::: warning 适用边界：仅限协作式切换
抢占式切换（信号处理、Go 1.14+ 异步抢占）可发生在任意指令处，**必须保存全部寄存器**。
:::

Note:
核心论证一句话：只要切换发生在显式函数调用点，编译器就已经按 System V AMD64 ABI 替我们处理了 caller-saved 寄存器的生命周期。同时主动交代反例（抢占式切换），体现边界意识。

---

## 6. 工程落地：三个关键细节与精简版汇编

:::: cols ratio=11:9
::: col
**① 为什么保留 rdi / rsi 的加载？**

- 首次启动时，coctx_make 将两个入口参数写在 regs[7]、regs[8]，必须装入 rdi / rsi 传给 CoRoutineFunc
- 后续恢复从 coctx_swap() 返回，调用方已视 rdi / rsi 被破坏，装入任何值无副作用

**② 为什么 rsi 必须最后加载？**

- rsi 同时是指向 next 的基址指针，提前覆盖会导致后续访存错误

**③ rsp 合并与 coctx_swap2 保护**

- 直接 movq %rsp, 104(%rdi)，省 1 条指令且不占 rax
- coctx_swap2 调 co_free_inner 前后保留 rsi 的 push / pop
:::
::: col
```asm title="优化后：coctx_swap（17 条）"
# 保存 cur（7 条）
movq %rsp, 104(%rdi)
movq %rbx, 96(%rdi)
movq %rbp, 48(%rdi)
movq %r12, 24(%rdi)
movq %r13, 16(%rdi)
movq %r14, 8(%rdi)
movq %r15, (%rdi)
# 恢复 next（9 条 + ret）
movq 48(%rsi), %rbp
movq 104(%rsi), %rsp
movq (%rsi), %r15
movq 8(%rsi), %r14
movq 16(%rsi), %r13
movq 24(%rsi), %r12
movq 96(%rsi), %rbx
movq 56(%rsi), %rdi  # arg1
movq 64(%rsi), %rsi  # arg2(最后)
ret
```
:::
::::

Note:
这三个细节是面试官最容易追问的“你是真改过还是背八股”的验证点。按向下箭头还有 ARM64 跨架构差异补充页。

--

## 补充：跨架构边界（为什么不能直接照搬 ARM64）

不同指令集架构的 ABI 约定不同，精简列表必须逐架构核对：

| 架构 | 调用约定 | 浮点 / 向量寄存器规则 |
| --- | --- | --- |
| **x86-64** | System V AMD64 ABI | xmm0–xmm15 全部为 caller-saved，协作切换无需保存 |
| **AArch64** | AAPCS64 | 要求 callee 保存 v8–v15 的低 64 位（即 d8–d15） |

::: important 工程约束
不能把 x86-64 的精简列表直接套用到 ARM64；同时保持 coctx_t.regs[14] 结构体偏移布局不变，确保零二进制兼容性风险。
:::

- **增量演进原则**：只删汇编中冗余的 movq 读写，不改动结构体大小与字段偏移，避免影响依赖固定偏移的调试工具或历史二进制模块

---

## 7. 量化验证与理性归因

1000 万轮（每轮 2 次切换），taskset -c 2 绑核，区分纯切换与公开接口：

:::: cols ratio=1:1
::: col
| 编译器 | 场景 | 原版 | 精简版 | 降幅 |
| --- | --- | ---: | ---: | ---: |
| GCC 7.5 | 纯切换 | 10.68 ns | 9.53 ns | **-10.8%** |
| Clang 23 | 纯切换 | 10.31 ns | 9.19 ns | **-11.0%** |
| GCC 7.5 | resume/yield | 52.13 ns | 50.51 ns | **-3.3%** |
| Clang 23 | resume/yield | 51.24 ns | 49.35 ns | **-3.1%** |

- **正确性验证**：条件变量交接、压测、svrkit 服务实跑
:::
::: col
```svg
<svg viewBox="0 0 480 195" width="480" height="195" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <text x="8" y="22" font-size="14" font-weight="700" fill="#1e293b">纯切换耗时对比（ns / 次，越低越好）</text>

  <text x="8" y="58" font-size="13" fill="#475569">GCC 7.5 原版</text>
  <rect x="128" y="44" width="218" height="20" rx="3" fill="#94a3b8"/>
  <text x="354" y="59" font-size="13" fill="#334155">10.68</text>

  <text x="8" y="88" font-size="13" fill="#1d4ed8" font-weight="700">GCC 7.5 精简</text>
  <rect x="128" y="74" width="194" height="20" rx="3" fill="#2563eb"/>
  <text x="330" y="89" font-size="13" fill="#1d4ed8" font-weight="700">9.53 (-10.8%)</text>

  <text x="8" y="134" font-size="13" fill="#475569">Clang 23 原版</text>
  <rect x="128" y="120" width="210" height="20" rx="3" fill="#94a3b8"/>
  <text x="346" y="135" font-size="13" fill="#334155">10.31</text>

  <text x="8" y="164" font-size="13" fill="#1d4ed8" font-weight="700">Clang 23 精简</text>
  <rect x="128" y="150" width="187" height="20" rx="3" fill="#2563eb"/>
  <text x="323" y="165" font-size="13" fill="#1d4ed8" font-weight="700">9.19 (-11.0%)</text>

  <line x1="128" y1="36" x2="128" y2="180" stroke="#cbd5e1" stroke-width="1.2"/>
</svg>
```
:::
::::

- **指令少 39% 而耗时降 11%**：现代 CPU 乱序执行可并行发射部分寄存器读写，换栈与 ret 跳转有固有开销
- **克制归因**：co_resume / co_yield 约 50 ns（含调用栈与指标统计），纯切换 11% 不等同于服务整体吞吐提升

Note:
这里主动展示工程理性，最能打动资深面试官：
1. 为什么指令少了 39%，耗时只降 11%？CPU 乱序执行可并行发射部分读写，换栈和 ret 跳转有固有开销；没测 PMU 计数器就不编造各部分占比。
2. 明确区分纯切换微基准（11%）与公开接口（3%）及线上服务整体吞吐，实事求是。

---

## 8. 复盘与方法论

1. **回到契约本身**：协作式切换发生在普通函数调用点，遵守 System V AMD64 ABI 只需保存 rbx、rbp、r12–r15 与 rsp
2. **扣紧边界与反例**：保留首次启动所需的 rdi / rsi 加载（且 rsi 置尾）与 swap2 保护；明确**不适用于抢占式切换**与 **ARM64**
3. **用数据说话、克制归因**：消除 11 条冗余指令 → 纯切换 **-11%**、公开接口 **-3%**，零 ABI 破坏、全量压测与服务实跑通过

::: tip 延伸交流方向
欢迎进一步讨论：独立栈 vs 共享栈的内存与拷贝权衡 · syscall hook 与 epoll 事件循环协作 · 微基准与线上吞吐归因方法。
:::

Note:
简洁收尾，邀请面试官就协程调度、ABI 细节、性能剖析或压测方法进一步交流。
