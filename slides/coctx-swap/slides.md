## 背景与核心成果

:::: cols ratio=11:10
::: col
**业务背景**

- 微信后台 svrkit 用 colib 执行协作式协程
- 单次请求多次等待 RPC / 锁，高频经过 coctx_swap
- 原版汇编每次冗余读写 6 个 **caller-saved** 寄存器

**优化思路**

- 依据 **System V AMD64 ABI** 删去多余寄存器读写
- 合并 rsp 保存指令，同步精简 coctx_swap2
:::
::: col
| 指标 | 优化前 | 优化后 | 变化 |
| --- | ---: | ---: | ---: |
| 指令数（含 ret） | 28 | 17 | **-39%** |
| 内存写 / 读 | 13 / 13 | 7 / 9 | **-46% / -31%** |
| 纯切换 (GCC 7.5) | 10.68 ns | 9.53 ns | **-10.8%** |
| 纯切换 (Clang 23) | 10.31 ns | 9.19 ns | **-11.0%** |
| resume / yield | ~52 ns | ~50 ns | **-3.2%** |
:::
::::

Note:
开场 30 秒先给结论：我在微信后台基础库 colib 中做过一次底层的汇编优化，针对 x86-64 协程上下文切换 coctx_swap，依据 System V AMD64 ABI 移除了多余的 caller-saved 寄存器保存与恢复。最终指令数从 28 条降到 17 条，纯切换耗时降低约 11%（~1.1 ns），经过公开接口降低约 3%。

---

## 为什么后台服务使用协程

线程由内核抢占调度；colib 采用**用户态协作式协程**：

- **主动让出**：仅在 yield 或等待 I/O 时交出 CPU，不陷入内核
- **同步写法、异步调度**：遇阻塞 I/O 挂起当前协程，线程先处理其他任务

```diagram title="用户态协程 I/O 挂起与恢复"
node a "协程 A 调用 recv" at (0,0) shape=round
node b "syscall hook 挂起 A" at (1,0) shape=box
node c "事件循环调度其他协程" at (2,0) shape=box
node d "fd 就绪 / 超时" at (2,1) shape=diamond
node e "恢复协程 A 继续执行" at (0,1) shape=round
edge a -> b label="无数据"
edge b -> c label="coctx_swap"
edge c -> d label="epoll_wait"
edge d -> e label="co_resume"
```

Note:
如果面试官熟悉协程，这页 20 秒带过；如果追问有栈/无栈或各语言对比，可以按向下箭头进入补充页。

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

Note:
面试常问点：为什么微信后台用有栈协程而不是 C++20 无栈协程？历史存量同步代码多，通过 syscall hook 可以无侵入接入，且不需要在调用链上层层传播 async/await。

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
对比中特别值得强调两处：一是 ucontext 慢在 sigprocmask 系统调用；二是 Go 1.14+ 异步抢占路径与协作路径保存寄存器的区别，正好呼应后面的 ABI 边界条件。

---

## colib 在 svrkit 中的工作方式

:::: cols ratio=3:2
::: col
**工作协程池复用**

1. Worker 预创建一批工作协程，空闲时入队并 yield
2. 事件循环取请求，分派给空闲协程并 co_resume
3. 等待 RPC / 锁时挂起，就绪后恢复同一协程继续
4. 请求结束后归还空闲队列

**核心结构**

- stCoRoutine_t：管理协程状态、入口与栈内存
- coctx_t：保存寄存器与 rsp（不存栈内容）
- pCallStack：线程局部 resume 链（非 CPU 栈）
:::
::: col
```diagram title="工作协程生命周期"
node q "空闲队列" at (0,0) shape=round
node r "执行业务函数" at (0,1) shape=box
node w "等待 RPC / I/O" at (0,2) shape=diamond
edge q -> r label="取请求 resume"
edge r -> w label="hook 挂起"
edge w -> r label="epoll 恢复" dashed
edge r -> q label="请求结束" ortho
```
:::
::::

Note:
重点澄清一个常见误解：等待下游 I/O 的工作协程仍占用一个工作池名额，不会去接新请求，因为它的函数调用栈和局部变量正挂在那里；线程只是去跑其他协程或事件循环。

--

## 补充：co_resume 内部流程

```c title="co_routine.cpp（简化）"
void co_resume(stCoRoutine_t* co) {
  stCoRoutineEnv_t* env = g_local_env;
  stCoRoutine_t* curr = env->pCallStack[env->iCallStackSize - 1];
  if (!co->cStart) {                       // 首次运行：构造初始上下文
    coctx_make(&co->ctx, (coctx_pfn_t)CoRoutineFunc, co, 0);
    co->cStart = 1;
    co->ctx.pco = co;
  }
  env->pCallStack[env->iCallStackSize++] = co;
  co_swap_wrapper(curr, co, env);          // 统计、共享栈处理 + coctx_swap
}
```

- **首次进入**：coctx_make 设入口为 CoRoutineFunc(co, 0)；返回后标 cEnd = 1 并 yield
- **后续恢复**：跳过 coctx_make，从上次 coctx_swap 的下一条指令继续返回

--

## 补充：coctx_t 与 regs[14] 布局

:::: cols ratio=1:1
::: col
```c title="coctx.h (x86-64)"
struct coctx_t {
  void *regs[14]; // 寄存器保存区（8B/槽）
  void *pco;      // 所属协程（swap2 用）
  size_t ss_size; // 栈大小
  char *ss_sp;    // 栈内存低地址起始
};
```

- ss_sp 为栈内存起始地址，不随调用变化
- regs[13] 保存挂起瞬间 CPU 的 rsp
:::
::: col
| 槽位（偏移） | 寄存器 | 角色 |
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

## 上下文构造与切换：coctx_make 与 coctx_swap

:::: cols ratio=1:1
::: col
**coctx_make（构造首次现场）**

1. 计算新栈顶 sp，向下 16 字节对齐
2. 栈顶上方清零，终止栈回溯
3. 入口 pfn 写入 \*(void\*\*)sp 作返回地址
4. regs[kRSP] = sp，参数写入 kRDI / kRSI

> [!TIP]
> ret 弹出 pfn 后 rsp = sp + 8，满足 SysV ABI 函数入口 rsp ≡ 8 (mod 16)。
:::
::: col
**coctx_swap(cur, next) 三步**

1. 当前寄存器与 rsp 存入 cur->regs
2. 从 next->regs 恢复寄存器并**换栈**
3. ret 从目标栈顶弹出返回地址跳转

```diagram title="换栈与 ret 跳转"
node s1 "1. 保存 cur 现场" at (0,0) shape=box
node s2 "2. 恢复 next 与 rsp" at (0,1) shape=box
node s3 "3. ret 弹出栈顶地址" at (0,2) shape=round
edge s1 -> s2 label="写入 cur->regs"
edge s2 -> s3 label="切到目标栈"
```
:::
::::

Note:
解释为什么不需要显式保存 rip：函数通过 call coctx_swap 进入时，返回地址已经由 CPU 压在当前协程的栈顶；切走再切回时，只要恢复 rsp，ret 就能精准回到调用点之后。首次启动则是 coctx_make 伪造了这个栈顶返回地址。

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

- **coctx_swap2**：协程结束自动释放时，先切到目标栈再调 co_free_inner，避免在自身栈上释放自身

---

## 问题定位：原版 coctx_swap 的冗余读写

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

Note:
标 ✗ 的 10 条指令（6 条写 + 4 条读）全部在操作 caller-saved 寄存器，外加第一行 leaq (%rsp), %rax 完全可以直接 movq %rsp, 104(%rdi)。总共可以砍掉 11 条指令。

---

## 理论依据：System V AMD64 ABI

| 类别 | 寄存器 | ABI 约定 | 协作切换处理 |
| --- | --- | --- | --- |
| **caller-saved** | rax, rcx, rdx, rsi, rdi, r8–r11, xmm0–xmm15 | 被调函数可修改；调用方自保 | **无需保存** |
| **callee-saved** | rbx, rbp, r12–r15 | 返回前必须原样恢复 | **必须保存/恢复** |
| **栈指针** | rsp | 指向当前函数调用栈顶 | **显式保存/恢复** |

- 对编译器而言，coctx_swap() 就是普通函数调用，活跃值已存入 callee-saved 或栈上

::: warning 边界条件：仅限协作式切换
抢占式切换（信号处理、Go 1.14+ 异步抢占）可发生在任意指令处，**必须保存全部寄存器**。
:::

Note:
这页是整个优化的核心论证。面试官如果问“怎么保证删了不会破坏调用方寄存器”，直接用编译器的视角回答：只要切换只发生在显式调用 coctx_swap 的点上，它就天然受 System V AMD64 ABI 约束，哪怕中间切出去跑了上千个其他协程，只要回来时 rbx/rbp/r12–r15 和 rsp 不变，调用方代码就完全正确。

---

## 关键细节：为什么保留 rdi 与 rsi 的加载？

:::: cols ratio=11:9
::: col
**1. 首次启动传参**

- coctx_make 将两个入口参数写入 regs[7]、regs[8]
- 首次切换必须装入 rdi、rsi，CoRoutineFunc 才能取参

**2. 后续恢复无副作用**

- 恢复方从 coctx_swap() 返回，已视 rdi / rsi 为已修改

**3. 顺序与 swap2 约束**

- rsi 指向 next，**必须最后加载**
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
这三个细节是面试高频追问点：
1. 为什么不删 rdi/rsi 的加载？（首次启动需要给 CoRoutineFunc 传参）
2. 为什么保存 rsp 少了一条指令？（leaq (%rsp), %rax; movq %rax, 104(%rdi) 合并为 movq %rsp, 104(%rdi)，同时省去对 rax 的占用）
3. coctx_swap2 中途要调用 co_free_inner，因为 rsi 是 caller-saved 会被调用破坏，所以原有的 push/pop 保护必须保留。

--

## 补充：跨架构保存规则不可直接照搬

不同指令集架构的 ABI 差异很大，精简策略必须逐架构核对：

| 架构 | 调用约定 | 浮点 / 向量寄存器规则 |
| --- | --- | --- |
| **x86-64** | System V AMD64 ABI | xmm0–xmm15 全部为 caller-saved，协作切换无需保存 |
| **AArch64** | AAPCS64 | 要求 callee 保存 v8–v15 的低 64 位（即 d8–d15） |

::: important 结论
不能把 x86-64 的寄存器精简列表直接套用到 ARM64；同时保留 coctx_t.regs[14] 结构体布局不变，避免破坏已有偏移约定。
:::

---

## 性能测试与归因分析

1000 万轮（每轮 2 次切换），taskset -c 2 绑核，区分纯切换与公开接口：

:::: cols ratio=1:1
::: col
| 编译器 | 场景 | 原版 | 精简版 | 降幅 |
| --- | --- | ---: | ---: | ---: |
| GCC 7.5 | 纯切换 | 10.68 ns | 9.53 ns | **-10.8%** |
| Clang 23 | 纯切换 | 10.31 ns | 9.19 ns | **-11.0%** |
| GCC 7.5 | resume/yield | 52.13 ns | 50.51 ns | **-3.3%** |
| Clang 23 | resume/yield | 51.24 ns | 49.35 ns | **-3.1%** |

- 正确性验证：条件变量交接、压测、svrkit 服务实跑
:::
::: col
```svg
<svg viewBox="0 0 450 230" width="450" height="230" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-body)">
  <text x="10" y="20" font-size="13" font-weight="700" fill="#222">纯切换耗时对比（ns / 次，越低越好）</text>

  <text x="10" y="56" font-size="12" fill="#444">GCC 7.5 原版</text>
  <rect x="120" y="43" width="240" height="18" rx="3" fill="#94a3b8"/>
  <text x="366" y="56" font-size="12" fill="#222">10.68</text>

  <text x="10" y="84" font-size="12" fill="#1d4ed8" font-weight="700">GCC 7.5 精简</text>
  <rect x="120" y="71" width="214" height="18" rx="3" fill="#2563eb"/>
  <text x="340" y="84" font-size="12" fill="#1d4ed8" font-weight="700">9.53 (-10.8%)</text>

  <text x="10" y="132" font-size="12" fill="#444">Clang 23 原版</text>
  <rect x="120" y="119" width="232" height="18" rx="3" fill="#94a3b8"/>
  <text x="358" y="132" font-size="12" fill="#222">10.31</text>

  <text x="10" y="160" font-size="12" fill="#1d4ed8" font-weight="700">Clang 23 精简</text>
  <rect x="120" y="147" width="206" height="18" rx="3" fill="#2563eb"/>
  <text x="332" y="160" font-size="12" fill="#1d4ed8" font-weight="700">9.19 (-11.0%)</text>

  <line x1="120" y1="34" x2="120" y2="178" stroke="#cbd5e1" stroke-width="1"/>
  <text x="10" y="206" font-size="11" fill="#64748b">指令减少 39%，耗时降约 11%：乱序并行访存 + 换栈/ret 固定开销</text>
  <text x="10" y="222" font-size="11" fill="#64748b">resume/yield 约 50 ns（含调用栈与指标统计），故整体降约 3%</text>
</svg>
```
:::
::::

Note:
这里主动展示冷静的工程判断力，往往最受面试官加分：
1. 为什么指令少了 39%，耗时只降了 11%？因为现代 CPU 乱序执行可以并行发射多条寄存器读写指令，而且换栈和 ret 分支跳转有固有开销；没有测具体 PMU 计数器前，不臆断每部分占比。
2. 明确区分微基准（11%）与公开接口（3%）和服务整体吞吐量，不夸大收益。

---

## 小结

1. **回到契约本身**：协作式协程切换发生在普通函数调用点，遵守 System V AMD64 ABI 只需保存 rbx、rbp、r12–r15 与 rsp
2. **盯紧边界与细节**：保留首次启动所需的 rdi / rsi 加载（且 rsi 置尾）；保留 coctx_swap2 调用前的 rsi 保护；明确**不适用于抢占式切换**与 **ARM64**
3. **收益与克制**：11 条冗余指令消除 → 纯切换 **-11%**，公开接口 **-3%**，零 ABI 破坏、全量压测通过

Note:
总结收尾，欢迎面试官就协程调度、ABI 细节、性能剖析或压测方法进一步提问。
