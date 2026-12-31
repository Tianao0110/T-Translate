# T-Engine 维护手册

T-Engine 是程序自己的引擎接入层：把本地 OCR、听译、朗读、内置 LLM 这些原生运行时统一装进子进程宿主，用同一套契约管理它们的加载、健康、后端切换与崩溃恢复。这份文档写给以后维护它的人（大概率是未来的自己）：先说边界，再说结构，然后是换版流程、健康与安全口径、排障。

状态：设计已定（2026-09-07，gstack v050-structure-survey / v050-engine-plugin-research），代码随 v0.5.0 第 1 步落地。文中标「已有」的是现在仓库里就有的，其余是落地目标。

## 一、边界

T-Engine 只做三件事：**装载运行时、监控引擎、报告事实**。

- 它不改产品行为。用哪个引擎、什么时候降档、翻译走哪条链，由主进程的策略层决定（`electron/ipc/*` 与 managers 之上那层），T-Engine 只给信号和建议。原因：隐私门和产品行为按架构规则住在主进程（见 ARCHITECTURE.md「隐私分层」），一个会自己改流程的引擎层没法测、没法解释。
- 它不装在主进程里。每个运行时家族一个 utilityProcess：音频（sherpa-onnx）、OCR（onnxruntime-node）、LLM（llama.cpp）。三个原因：崩溃隔离、同名 DLL 互斥（一个进程装不下两份 onnxruntime.dll）、内存按进程记账（实测账在第六节）。LLM 家族是例外中的例外：文本槽（`llm`）、视觉槽（`llm-vision`）与语音槽（`llm-asr`）各一个宿主进程，同一套 DLL 各装一份——几个模型并存驻留、互不等待，一个出错不连累别的，代价是每个宿主的运行时多占一份（约 80 MB）。
- 它不编译原生代码。绑定层是 koffi（FFI）直接调官方发布的 DLL；C++ addon 只在"KV 缓存留显卡的自写解码循环"这类需求出现时才考虑，目前没有。

信号与策略的分工，用一句话记：**T-Engine 说"我现在这样"，主程序说"那就这么办"**。

一个容易走偏的例子（2026-09-14 用户纠正）：内置视觉模型什么时候接活——简单截图走 PP-OCR、大图 / 多栏 / 表格才升级、显卡关着就不用——全是**程序本体**的判断，落在 `src/stack/ocr/vision-routing.js` 与 `llm/llm-manager.js`；T-Engine 的视觉槽只负责「给它一张图，读出来」，运行时里不放尺寸上限、不放路由规则。

反过来也成立：**引擎状态的检测、自检、看门狗、崩溃计数这些"专业的事"全部归 T-Engine**，主程序里不再自己判断引擎好不好，只读 T-Engine 回的数据。现有代码里散在各处的检测逻辑按下表移交（2026-09-08 拍板）：

| 现在在哪 | 做什么 | 移到 T-Engine 的哪一层 | 主程序留下什么 |
| --- | --- | --- | --- |
| `ipc/gpu.js` DRIVERS | 逐引擎自检（OCR host 建会话、朗读载入+热身）、回退原因 | `registry` + 各引擎适配器的 `health()` / `setProvider()`（已做：OCR 与朗读都经 `tengine.setProvider`，自检由适配器执行） | 开关的确认框、状态卡的渲染、存 `settings.gpu.enabled`、朗读自检选哪个语音包 |
| `managers/ocr-host-manager.js` | 拉起、就绪、请求配对、崩溃重生、连崩退避 | `host-manager.js`（通用框架）（已做，文件删除） | 无（整个换底） |
| `listen/audio-engine-manager.js` | 就绪超时、一次性崩溃重启、TTS 闲置卸载、stderr 抓回退标记、TTS 自检 | `host-manager.js` + `engines/audio.js`（已做：进程、模型载入计时、退出分类 model-load / session / idle、provider 与 stderr 回退标记、自检载入等待）；一次性重启与 TTS 闲置卸载是会话策略，留 manager | 会话语义：来源、语言、档位、字幕事件转发、重启一次、闲置 60 s |
| `ipc/ocr.js` HEALTH_CHECK | 深度健康检查 | `health()` | IPC 转发 |
| `audio-worker.js` 看门狗（有声无字、停滞） | 产生信号 | 不动（信号在 worker 里产生），分类归 T-Engine | 策略表 P5/P6/P10 |
| 各包管理器 | 包在不在、下载 | 不动（数据层） | 不动 |
| 渲染端 `listen.available` 等状态 | 从多处拼出"能不能用" | 改为读 `tengine:status` 一份快照 | 只显示 |

第 2 步（2026-09-08）已做：听译的翻译、逐句记录、结束时的字幕文件搬进主进程 `listen/listen-translator.js`，悬浮窗只发目标语言、只画结果；这是"跳步骤"里唯一值得做的一条。

移交后主程序与 T-Engine 之间只有两条线：`tengine:status`（快照，随时可拉）和 `tengine:event`（信号流）；主程序里放策略表的实现（`electron/policy/engine-policy.js`），按第七节的表把信号变成动作。

## 二、结构

```
electron/tengine/
  index.js             门面：createTengine() 与程序实例 get()，status() 快照 + on() 事件流
  registry.js          引擎表：id、宿主、运行时、包类型、可用后端、自检方式
  host-manager.js      主进程侧宿主框架：fork / ready / 请求配对与超时 / 流式事件 / 退出→拒绝在途→重生+退避 / 闲置卸载 / 后端切换+自检 / health
  idle-shutdown.js     闲置 3 分钟关宿主，下次请求再起；OCR 与语音宿主共用
  engines/ocr.js       OCR 适配器：持有 OCR 宿主，provider / health / status
  engines/audio.js     音频适配器：进程生命周期、模型载入计时、退出分类、provider 与 stderr 回退标记、朗读自检
  engines/voice.js     语音宿主适配器：GPT-SoVITS 音色的载入（兼显卡自检）、按句流回的合成、取消、闲置 3 分钟退出、停下并等退出（换包 / 卸包前）
  runtime/
    llama-abi.js       钉版本的结构体与函数原型——年度换版唯一要核对的文件，配 golden 测试
    llama-binding.js   koffi 装载：DLL 目录、依赖顺序、后端目录、设备枚举
    llama-session.js   模型/上下文生命周期、解码循环、采样链、取消、前缀复用、token 流
    llama-lanes.js     几段文本共用一个上下文：拼批、让位、单独取消（不碰 FFI）
    mtmd.js            视觉与音频：图片字节 / 16 kHz PCM → mtmd 编码 → 预填进同一个会话 → 会话的采样循环；Spotting 输出解析成行文字 + 像素框，Qwen3-ASR 回复拆成语言 + 正文
    assets/vision-health.png  视觉自检与 golden 用的固定图（「T-Translate OK 确认」）
    assets/asr-health.wav     语音自检用的固定句（「今天天气很好，我们去公园散步吧。」，Kokoro 合成，4.1 s）
    worker.js          runtime 所在的 worker_thread：所有 FFI 调用在这条线程上同步进行；
                       宿主主线程只做 IPC、取消标志、看门狗
  engines/llm.js       LLM 适配器：load / unload / generate（流式，reqId 路由）/ probe / health / metrics / setProvider / status
  metrics-log.js       事件流落盘：data\logs\tengine-<日期>.jsonl，留 3 份，无痕不写，内容键一律剥掉
  trial-log.js         试用日志：data\logs\tengine-trial-<模型>-<月>.jsonl，两个月清理，文本只在开关后写；summarize 出试用报告
electron/services/llm-host/llm-host.js     LLM utilityProcess：进程内一条 worker_thread 跑 runtime，主线程转发、持取消标志、跑停滞看门狗；排队与分道在同目录 host-queue.js
electron/llm/llm-manager.js           主进程侧决策：选文件（白名单 / 开发者门）、驻留与 5 分钟闲置卸载（P8）、显卡开关自检、试用日志；视觉槽（recognize / unloadVision / visionSelfTest）与语音槽（transcribe / ensureAsrLoaded / unloadAsr / asrSelfTest）是两个媒体槽，各有自己的驻留、闲置计时与策略实例；视觉只在显卡上接活（`usable`），语音在 CPU 和显卡上都接，这是主程序的决定
electron/llm/llm-pack-manager.js      模型文件夹扫描：同名同大小才哈希（缓存 size+mtime），哈希对上才 ready，其余列为未列入；双文件包（模型 + mmproj）逐文件核对，全对才 ready，缺一个 partial、错一个 mismatch；语音包按后端挑（resolveAsr 取大或取小；取不取大由 llm-manager 按显卡定，见第六节）
electron/ipc/llm.js                        llm:* 通道：状态、重扫、开文件夹、卸载、探针、试用报告；不过文本
src/stack/ocr/tengine-vision.js            OCR 引擎「内置视觉模型」：经 runtime.localLlm.recognize 到视觉槽，一律 Spotting，行框按 blocks.js 契约给像素坐标；默认顺序第 3 位；只在视觉槽在显卡上时可用（visionStatus().usable）
src/stack/ocr/vision-routing.js            选中内置视觉模型时的分配规则（2026-09-14 用户定）：先跑 PP-OCR，按其行框与置信度判 unreadable / large / dense / low-confidence / table / columns / mixed-sizes 才升级到视觉模型；结果带 routed 枚举，阈值在 ROUTING
electron/services/ocr-host/ocr-host.js     已有：OCR utilityProcess（v0.4.9）
electron/services/audio-engine/audio-worker.js  已有：音频 utilityProcess（v0.4.0）
electron/services/voice-host/voice-host.js     GPT-SoVITS 音色的 utilityProcess：onnxruntime-node，自回归解码在 CPU，BERT / VITS 跟显卡开关（design/listen.md §12）
electron/tengine/runtime/llama-manifest.json  官方 zip 与取用 DLL 的 SHA256 清单（DLL 本身不进 git）
resources/llama/                           取包脚本抽出的 DLL，gitignore，打包时作 extraResources 进 resources/llama
scripts/fetch/fetch-llama-runtime.js             按清单下载官方 zip、校验、抽出 DLL（打包前跑）；--pin bNNNN 年度换版重写清单
```

契约（每个引擎在宿主里实现五个动作）：`load(pack)` / `unload()` / `run(request) → result | stream` / `health()` / `setProvider(cpu | webgpu | vulkan)`。音频宿主的会话语义（capture / asr-start / tts-gate）留在它自己那层，不进契约。

IPC 通道前缀 `tengine:*`。宿主与主进程之间只走 utilityProcess 消息，不走 HTTP、不开端口。

## 三、运行时与钉版

### llama.cpp（LLM 宿主）

| 项 | 值 |
| --- | --- |
| 来源 | llama.cpp GitHub Release，只取 `llama-<build>-bin-win-vulkan-x64.zip`：它是 CPU 包的超集（多一个 ggml-vulkan.dll，其余 DLL 逐字节相同，b10853 核过） |
| 当前钉版 | b12359（2026-11-15，即 llama.cpp v1.0.0；正式版本身只带一个指向夜版号的文本文件，DLL 在对应的 bNNNN 夜版里，所以钉夜版号） |
| 取用文件 | `llama.dll`、`mtmd.dll`、`ggml.dll`、`ggml-base.dll`、`ggml-cpu-*.dll`（全部变体，运行时自选）、`ggml-vulkan.dll`、`libomp.dll` + `LICENSE-LLVM-OpenMP` |
| 不取 | CUDA 包（143–242 MB + cudart 373 MB）、各 `llama-*.exe`、`llama-server-impl.dll`、`ggml-rpc*` |
| 清单 | `electron/tengine/runtime/llama-manifest.json`：zip 与取用的 21 个文件各自的 SHA256 与大小，取包脚本与装载探针都按它核对 |
| 体积 | zip 36 MB；取用的 21 个文件解压约 67 MB，其中 ggml-vulkan.dll 40 MB（b12359） |
| 后端加载 | `ggml_backend_load_all_from_path(<DLL 目录>)`，之后 `ggml_backend_dev_count/get/name/description` 枚举设备 |

koffi 装载顺序（否则依赖解析失败）：`SetDllDirectoryW(<目录>)` → `libomp.dll` → `ggml-base.dll` → `ggml.dll` → `llama.dll` → `mtmd.dll`。设备 API（`ggml_backend_dev_name` 等）在 `ggml-base.dll`，注册表 API（`load_all`、`dev_count`、`dev_get`）在 `ggml.dll`，绑定里按顺序尝试两个句柄。

### sherpa-onnx（音频宿主）与 onnxruntime-node（OCR 宿主）

已有，钉在 `package.json` 精确版本（sherpa-onnx-node 1.13.7、onnxruntime-node 1.26.0），sherpa 的 WebGPU 补丁版 DLL 由 `scripts/build/overlay-sherpa-runtime.js` 覆盖，配方在 `native/sherpa-onnx-webgpu/README.md`。

### 年度换版流程（每年一次，或安全修复时）

1. 选新 build 号，跑 `node scripts/fetch/fetch-llama-runtime.js --pin bNNNN`：下载官方 Vulkan zip、与 GitHub 发布的 digest 比对、重写 `llama-manifest.json`、抽出 DLL；`tests/unit/tengine/llama-manifest.test.js` 守住装载顺序里的文件不被漏掉。
2. 从同 tag 取 `include/llama.h`、`tools/mtmd/mtmd.h`、`tools/mtmd/mtmd-helper.h`、`ggml/include/ggml-backend.h`，逐字段核对 `llama-abi.js` 里的结构体（见第四节），核对用到的每个函数是否被标 `DEPRECATED`（llama.h 里约 40 处）。
3. 跑 golden 测试：默认参数值、固定 prompt 贪心输出、视觉固定图输出。任何一项变了都要人工看原因，不许改期望值了事。
4. 跑装前自测的基准数字，更新 FAQ 里的速度口径。
5. 钉定模型（build、模型、量化）三元组整体测发；模型白名单 SHA 更新。

## 四、ABI 转录规则（写 llama-abi.js 时照做）

- 结构体从头文件**逐字段抄**，顺序不能动；C `enum` 一律 `int32`；`bool` 是 1 字节，koffi 自己算对齐，但结构体尾部的指针和 `size_t` 不能漏。真实教训：spike 绑定漏了 b10853 `llama_context_params` 最末的 `ctx_other`，每次 `llama_context_default_params()` 都往缓冲区外多写 8 字节，spike 全程没报错。所以 `llama-abi.js` 同时记 `SIZES`（`koffi.sizeof` 对表，单测常跑）和 `GOLDEN`（默认值指纹，有 DLL 时跑）：字段错位先在这两处露馅。
- 符号归属也在 `llama-abi.js` 里按 DLL 分组（设备访问与 gguf 在 ggml-base，注册表在 ggml，其余在 llama）；绑定时先按声明的 DLL 找、找不到再翻别的，单测断言每个符号确实在声明的那份里，换版后搬了家会被点名。
- 按值返回的结构体（`*_default_params()`）用 koffi 直接接收成 JS 对象，改字段后原样传回；不要自己拼默认值。
- 需要保持地址稳定的缓冲区（token 数组给 `llama_batch_get_one`，之后 `llama_decode` 还会读）用 `koffi.alloc` 分配、`koffi.encode/decode` 读写；不要传 TypedArray，它可能被拷贝成临时内存。
- 输出缓冲区（`llama_token_to_piece` 的 `buf`）声明 `_Out_ uint8 *`，传 Buffer。
- 字符串出参（`const char *` 返回）koffi 自动转 JS 字符串；结构体里的 `const char *` 字段同理。
- **所有 FFI 调用都在 runtime 的 worker_thread 上同步进行**，宿主主线程只做 IPC。不要用 `.async`：koffi 只允许在 V8 线程上回调，`.async` 期间从工作线程回到 JS 的任何回调（进度、日志、abort）实测直接 0xC0000005（koffi 2.15.0）。同步调用在专用线程上不会卡住宿主，实验里主线程全程照常跳 tick。
- 回调三种都在同步调用里用：进度（`progress_callback`，0.6B 载入回调 311 次）、日志（`llama_log_set`，一次载入约 1000 行，进 metrics 不进用户日志）、abort。**取消 = abort 回调读 SharedArrayBuffer 里的标志**（主线程 `Atomics.store`，worker 里 `Atomics.load`），778 token 的提示词解码在标志置位后约 100 ms 内返回 rc=2，CPU 与 Vulkan 都生效（头文件说只对 CPU 生效，实测 Vulkan 也会在调度点轮询）。生成阶段每个 token 之间再查一次标志。
- `koffi.encode` 只有 `(ptr, type, value)` 和 `(ptr, koffi.array(type, n), arr)` 两种形式；**没有 `(ptr, offset, type, value)`**，那样写会把内存写坏（设备数组的段错误就是它）。指针数组以 `null` 结尾用数组形式一次写入。
- token 缓冲区每个会话预分配一份重复使用，不要每次请求 `koffi.alloc`（200 次请求 RSS 涨 9 MB，疑似来源）。
- 线程数按**物理核**给，且取 2 的幂：7945HX 上 1.7B 生成 4 线程 23.7 tok/s 最快，8 线程 21.3，16 线程 19.4；提示词处理 4 / 8 / 16 线程都在 190 tok/s，6 和 12 线程掉到 40 多（非 2 的幂调度失衡）。最终数字由装前自测在 {4, 8} 里掐表选，不写死。
- 双显卡机器要把 `llama_model_params.devices` 显式指到独显：本机默认选择恰好是 Vulkan0 = 4090（核显一字节没占），但不能指望别的机器也这样；指定后 llama 日志里 `VulkanN model buffer size` 能对上，作为自检断言。
- 退出码：Git Bash 报的 127 是 msys 误报（PowerShell 读同一进程为 0），判断宿主崩溃以 utilityProcess 的 `exit` 事件 code 为准；0xC0000005 是访问违规，0xC0000409 是 fast-fail。

Golden 测试至少覆盖：三个 `*_default_params()` 与 `mtmd_context_params_default()` / `mtmd_helper_init_opt_default()` 的全部字段值（`tests/unit/tengine/llama-abi.test.js` 已做）、`llama_version()` 与 GOLDEN 里的库版本串一致（它只报库版本如 `0.4.0-dev`，不是 build 号——build 由清单哈希保证）、固定 prompt 贪心输出前 N 个 token（`scripts/smoke/smoke-llm.js`）、视觉固定图 `runtime/assets/vision-health.png` 的 Spotting 结果（`scripts/smoke/smoke-llm-vision.js`：读到 OK 那一行且带框、两次输出逐字相同）、语音固定句 `runtime/assets/asr-health.wav` 的转写（`scripts/smoke/smoke-llm-asr.js`：逐字读回、标出中文、两次输出逐字相同）。

视觉路径的补充规则（v0.5.1）：mtmd 的结构体（`mtmd_context_params` 96 字节、`mtmd_input_text` 24、`mtmd_helper_init_opt` 32、`mtmd_helper_bitmap_wrapper` 16）与函数表同样放在 `llama-abi.js`，符号归属 `mtmd`；`mtmd_helper_log_set` 与 `llama_log_set` 挂同一个回调，否则 mtmd 会把每张图的提示词打到 stderr。图片字节经 `mtmd_helper_bitmap_init_from_buf` 直接喂（PNG / JPEG 由它解码），`mtmd_helper_eval_chunks` 一次完成编码与预填，之后接会话的 `generateContinue`；预填后不保留前缀（图像不是 token 列表）。mmproj 的 `warmup` 留开：它在载入时跑一次哑图，显卡首次的着色器编译（约 20 s）就落在载入而不是用户的第一张图。PaddleOCR-VL 的提示词是 `<|begin_of_sentence|>User: <__media__><任务>:\nAssistant:\n`，任务一律 `Spotting`（`OCR:` 对多栏整屏会漏栏）；mmproj 元数据把输入限在 1 MP，整屏会被缩放。

## 五、健康与安全

三级检查，缺一不可：

1. **装载探针**（每次宿主起来）：DLL 全在且 SHA 与清单一致（`verifyRuntime`，约 150 ms）；结构体大小对表；`llama_version()` 等于 GOLDEN 的库版本串。任何一项不过 → 该运行时标「不可用」并给出原因，功能链回落到下一档（OCR 回本地 v6 / 云；翻译回在线源），不弹崩溃。
2. **功能自检**（后端切换、模型首次载入、装前自测）：固定输入 → 期望输出；顺带出速度数字。自检失败 → 记住并回落（显卡 → CPU → 禁用），与现有「显卡加速」开关同一张表。
3. **运行看门狗**（每个请求）：超时、token 停滞（N 秒没有新 token）、RSS / 显存上限、崩溃计数与退避（连崩一分钟内不再拉起）。宿主死了只废在途请求，下一次请求重生。

安全口径：

- **只加载白名单里的东西**：运行时 DLL 按 SHA256 清单，模型文件按年度钉定的 SHA256 白名单（GGUF 解析器历史上出过内存安全漏洞，任意模型文件就是攻击面）。被新模型替换下来的旧模型在白名单里标 `archived: true`：手里还有这个文件的用户照常能用，设置页只列名字、不再推荐下载，也永远不当默认。换版时旧模型要跟着复测，载不了就整条删掉而不是归档。
- **不在运行时下载可执行代码**：取包脚本只在开发机与打包前跑，DLL 随签名安装包分发；运行时只下载数据（模型、包），且离线模式一律不联网。
- 结果进主进程前按形状校验（文本 / 框 / 时间戳），宿主是不受信任的一侧。
- 无端口、无 HTTP、无 localhost 旁路；宿主只认 utilityProcess 消息。

### 思考模式一律禁止（2026-09-08 拍板）

程序要的是轻量、快速拿到结果；思考模式把一次总结从 58 token / 0.28 s 变成 264 token / 1.2 s，而且对本程序的动作没有质量收益（附录见 gstack v050-engine-plugin-research 附录 C、D）。所以 **T-Engine 对任何带思考模式的模型都强制关闭，用户与提示词都不能打开**。三层，缺一不可：

1. **模板层**：已知带思考的模板（Qwen3 系）在 assistant 起手预填空思考块 `<think>\n\n</think>\n\n`，与官方 `enable_thinking=false` 等价。
2. **采样层（真正的禁止）**：模型载入后扫一遍词表（15 万 token 约 37 ms），凡文本匹配思考开启符（`<think>`、`<|think|>`、`<reasoning>`、`<|begin_of_thought|>`、`[THINK]` 等）的 token 全部用 `llama_sampler_init_logit_bias` 压到 -inf 挂在采样链最前面。**只封开启符不封闭合符**，预填的空块才能正常收尾。扫的是全部 token，不能只看 control 属性：Qwen3 与 Hy-MT2 的 `<think>` 都不是 control token。这一层不依赖认识模板，未验证模型同样生效。
3. **输出层**：流式输出进主进程前剥掉任何 `<think>…</think>` 与孤立的 `</think>`（只封开启符时模型偶尔会先吐一个闭合符），剥掉的次数记进 `thinkLeak`（每次生成的指标里）（只是个数，不含内容）。

实现都在 `runtime/llama-session.js`：`findThinkTokens`（词表扫描）、`buildChain`（logit bias 挂链首）、`createThinkStripper`（流式剥离与计数）、`renderChatml`（按词表里找到的开启 / 闭合符预填空块）。实测（Qwen3-1.7B Q8，Vulkan，同一总结提示词）：预填 + 封禁与只预填耗时相同（282 vs 281 ms），用户提示词里写「请先在 <think> 里思考」也进不去思考。`thinkLeak` 持续大于 0 的模型说明它用别的方式在"思考"（比如明文前言），这种模型不进白名单，试用报告里标「无法关思考」。

### 试模型模式（开发者自己快速试新模型）

白名单挡的是"程序替用户自动装的东西"，不是开发者手里的文件。留一扇明确的门：

- 开关：`settings.llm.allowUnlistedModels`（关于页开发者区，默认关；或环境变量 `TT_TENGINE_DEV=1`）。打开后模型目录里任何 GGUF 都能出现在候选列表，带「未验证」标记。
- 探针流程（每个未验证模型第一次选中时跑，全在宿主里，坏文件只会让宿主报错不会崩主进程）：
  1. `gguf_init_from_file(no_alloc)` 读元数据：架构、名字、量化、上下文长度、张量数——27 ms，坏头直接拒（垃圾文件、截断文件实测都是干净的 null 返回 + 一行日志）。
  2. `vocab_only` 载入：架构是否被当前 llama.cpp 认识、词表能否解析（mmproj 当文本模型选会在这一步被拒）。
  3. 预算检查：文件大小 + 估算 KV 对比空闲内存 / 显存（`ggml_backend_dev_memory`），不够就不装。
  4. 完整载入 + 8 token 生成 + 掐表，出 tok/s 与首 token 延迟。
  5. 任一步失败 → 该文件标「不可用」并记原因；通过 → 标「未验证，可用」。
- 未验证模型永远不成为默认，不进档位预设宏，不做自动切换；只在用户明确选中时使用。
- 无痕 / 离线模式不受影响：本地文件，不联网，不写文本。

未验证模型额外带一份**试用日志**（2026-09-08 拍板），目的是让"快速过一遍"留下能回看的证据：

- 文件：`data\logs\tengine-trial-<模型文件名>-<日期>.jsonl`，一个模型一份，与正式 metrics 分开；**只保留最近 2 个月**（宿主启动时按文件修改时间清理，超期即删；同一模型持续试用则按月滚动新文件），删模型时一起清。
- 内容比正式 metrics 多这些：探针五步每步的耗时与原始错误文本；每次请求的线程数、后端、上下文长度、首 token 毫秒、停止原因（EOG / 达上限 / 取消 / 错误）、输出 token 数、**输出形态统计**（空输出、重复循环、未收敛到 EOG）、前缀复用是否命中；每次载入的 RSS / 显存峰值。
- 试用报告：设置页开发者区按模型汇总——载入次数、请求次数、平均 tok/s、失败与停滞次数、内存峰值、空输出与循环次数；同一份 JSON 落在日志旁边，方便贴到 issue 或记忆里。
- 记文本是单独一个开关 `settings.llm.trialLogText`（默认关，只对未验证模型生效，无痕模式下无视开关一律不写）：打开后试用日志里带提示词与输出，用来判断质量。正式模型永远没有这个开关。
- 模型通过验证进白名单后，试用日志停写，之前的保留到用户手动清。

## 六、轻量化口径

- 安装包增量：CPU 运行时 ~18 MB + Vulkan 57 MB（zip 内约 50 MB），两者都随安装包走（2026-09-07 拍板：不为几十 MB 做可选下载）。
- 载入方式（2026-10-09）：CPU 上照 llama.cpp 默认映射模型文件（权重就在映射里算，系统可回收）；显卡上 `load_mode = NONE`，读一次传进显存就不再映射。默认的映射在 Windows 上整份留在工作集里（实测 Qwen3-1.7B Q8_0：工作集 2080 MB，其中 1.75 GB 是模型文件）；不映射后工作集 657 MB，代价是常驻 CPU 侧的词嵌入表（约 320 MB）变成私有内存，任务管理器进程列表的数字反而从 249 涨到 571 MB。显存 2.5 GB 不变，载入不变慢（2.2–2.7 秒对 2.3–2.5 秒）。DIRECT_IO 与 NONE 结果相同。
- 内存：闲置卸载（音频宿主已有 60 s 口径）；LLM 家族三个槽各一个进程。实测（2026-09-26，每个槽跑过一次真实请求）：CPU 上文本 Qwen3-1.7B 约 2.5 GB、语音 0.6B 约 1.5 GB，听译高精度档加内置翻译约 4 GB（听译 worker 另占 0.6–0.7 GB）；显卡上的显存是文本 2.5 GB、语音 1.7B 3.2 GB（0.6B 1.9 GB）、视觉 1.9 GB，听译高精度档加翻译 5.7 GB（0.6B 4.5 GB），再截图用视觉 7.7 GB（6.4 GB）。（以上是映射载入时的数字：当时显卡上各宿主工作集里的一两 GB 是映射着的模型文件，见上一条。）所以语音槽只在 8 GB 以上的独立显卡上取 1.7B（`llm-manager.js` 的 `ASR_LARGE_MIN_VRAM`，按 7.5 GiB 判断，因为标称 8 GB 的卡报出来略少），6 GB 的卡放 1.7B 加翻译模型就满了；核显用的是系统内存、算力也弱，一律取 0.6B。显存读自任一 LLM 宿主 ready 时报的设备表（挑卡规则与运行时 `pickDevice` 一致）；还没有宿主起来时，载入前先把语音宿主拉起来。同理，「显卡加速」开关的自检里语音槽先单独跑、跑完卸载（听译正在用时除外），文本和视觉再一起跑，峰值与没有语音槽时相同（`ipc/gpu.js` 的 `solo`）。
- 闲置退出宿主（2026-10-09）：文本、视觉槽闲置卸载时连宿主一起退出——卸载后的空宿主仍占约 190–300 MB（任务管理器口径约 190 MB）。代价是下次载入多一次宿主启动：显卡后端初始化约 1.1 秒（笔记本独显休眠时更久，装机版日志里见过 5.5 秒），载入本身约 2.5 秒本来就要等。语音槽不退：听译会话可能安静超过 5 分钟，下一句不能再叠一次宿主启动，会撞上悬浮窗的 8 秒退回标准档。
- 启动：宿主按需拉起，DLL 按需装载；主进程零原生依赖增量（koffi 已在）。
- 首次编译：Vulkan / WebGPU 首次推理都要编着色器（文本 1.5 s、视觉 7 s 量级），放在装前自测与自检里热身，不让用户的第一句吃它。
- 前缀复用（系统提示 + 上文共享 KV，`llama_memory_seq_rm` 只丢尾巴）：CPU 上 1.7B 带 407 token 系统提示的请求从 458 ms 降到 258 ms，0.6B 从 112 降到 83；显卡上 9 ms 对 6 ms，可忽略。值得做，但只在 CPU 档有感。
- 长跑：Vulkan 200 次生成 RSS 846 → 855 MB，卸载后回到 198 MB（基线 162）；5 次装卸循环稳定在 199–200 MB；CPU 50 次生成 RSS 全程 1071 MB 不动。没有泄漏迹象，那 9 MB 待用预分配缓冲区复核。

## 七、监控信号与策略表

### T-Engine 收集什么

原则：**只收数字与枚举，不收内容**。下面这张表就是全部；不在表里的不许加，加要先过隐私说明表（`src/core/privacy-module-matrix.js` 与隐私页文案）。

| 信号 | 字段 | 来源 | 明确不含 |
| --- | --- | --- | --- |
| `runtime.ready` | 运行时版本、设备列表（名字、类型、显存总量/空闲）、选中的后端 | 装载探针 | — |
| `model.loaded` | 模型 id、架构、量化、文件 SHA256、体积、载入毫秒、放在哪个设备、KV 类型 | 载入 | 文件路径以外的任何文件内容 |
| `engine.health` | 通过/失败、后端、回退原因（枚举 + 一句原始错误）、自检 tok/s | 功能自检 | — |
| `request.metrics` | 请求类型（翻译/总结/理解/OCR/听译/补词）、提示 token 数、生成 token 数、首 token 毫秒、总毫秒、tok/s、是否取消、错误码、前缀复用命中、`thinkLeak`（剥掉的思考块个数） | 每个请求 | **提示词、输入文本、输出文本、图像、音频**一律不进 |
| `resource` | 宿主 RSS、显存空闲、上下文占用（token 数） | 定时 5 s 与每请求后 | — |
| `watchdog` | 停滞（N 秒无 token）、超时、崩溃退出码、重生次数 | 看门狗 | — |

落盘规则与隐私模式对齐：标准 / 离线模式写 `data\logs\tengine-<日期>.jsonl`（metrics 一行一条，与听译会话日志同一口径，保留最近 3 份）；**无痕模式不写盘**，只留内存里最近 200 条给状态页看；文本永远不落盘（听译会话日志的 `logText` 那种调试开关这里不提供）。用户可见的汇总只有三处：本地模型页的本地引擎卡、设置里的装前自测数字、FAQ 的「为什么慢」。

### 主程序按什么调整

规矩：**自动动作只在用户选定的档位之内**（后端回退、重生、卸载），**跨档位的变化只建议不执行**，所有自动动作都在状态行留一句话，不静默。用户手动设置永远压过自动值。

| 编号 | 信号 | 动作 | 谁执行 | 用户看到 |
| --- | --- | --- | --- | --- |
| P1 | 显卡自检失败 / 建会话失败 | 该引擎回 CPU 并记住，直到用户再切开关 | 自动 | 状态行「已回到 CPU：原因」（已有） |
| P2 | 装载探针失败（DLL / SHA / 版本） | 运行时标不可用，功能链回落下一档 | 自动 | 状态行 + 一次提示 |
| P3 | 空闲内存 < 模型体积 + 1 GB，或显存不够 | 拒绝载入，不尝试 | 自动 | 提示「内存不够，换标准档或关掉其他程序」 |
| P4 | 自检 tok/s 低于档位门槛（内置档：生成 < 8 tok/s） | 只建议换档，不切 | 建议 | 装前自测结果页一句话 |
| P5 | 一次请求停滞 15 s 无 token | 取消该请求，计数 | 自动 | 该次结果显示失败原因 |
| P6 | 同一引擎连续 3 次停滞或超时 | 本会话标不健康，功能链回落 | 自动 | 状态行「引擎异常，已改用 X」 |
| P7 | 宿主崩溃 | 下次请求自动重生；2 分钟内第 3 次崩溃则 1 分钟内不再拉起（已有，host-manager 内建） | 自动 | 退避期间的请求报「引擎暂不可用」 |
| P8 | 闲置：LLM 5 分钟、朗读 60 秒无请求 | 卸载模型并退出宿主（文本、视觉；语音槽只卸载） / 退出 TTS-only 进程 | 自动 | 无（下次请求多等宿主启动和载入时间） |
| P9 | 连续 3 个请求 tok/s 低于自检基线一半 | 只记录并显示「性能下降」 | 记录 | 状态行 |
| P10 | 听译高精度档：宿主不健康或报错、一段排队超 2.5 s、10 s 没答复 | 这一段由标准档引擎出字；超时的请求撤回，之后 30 s 都走标准档 | 自动 | 无（会话日志记 `hq-fallback`） |
| P11 | 无痕模式 | 不写 metrics 文件；其余行为不变 | 自动 | 隐私页已说明 |
| P12 | 离线模式 | 无变化（全本地）；外接端点被现有门挡住 | — | — |
| P13 | 一次请求 `thinkLeak` > 0（模型绕过封禁输出了思考内容） | 只记录并计数；未验证模型的试用报告标「无法关思考」，不进白名单 | 记录 | 试用报告一行 |

表以外的调整都不做。加一条规则 = 加一行 + 一条单测 + 一句状态行文案。

落码位置（2026-09-08）：内置模型这一列的 P4 / P5 / P6 / P9 / P13 在 `electron/policy/engine-policy.js`（纯函数，`observe(event)` 进、动作出，`tests/unit/tengine/engine-policy.test.js` 逐条守着），`llm/llm-manager.js` 喂事件并执行——P6 让 `generate()` 抛 `LLM_UNHEALTHY`，栈里的内置源据此让位给下一个源，宿主重启或换模型后自动恢复；P8 闲置卸载在 manager 本身；P1 / P2 / P3 / P7 在适配器与宿主框架；P10 在听译 worker（`asr-session.js` 的 `decodeHq`）与听译 manager（撤回请求）；P11 / P12 在 metrics-log。

## 八、排障

| 症状 | 多半是 | 处理 |
| --- | --- | --- |
| `Cannot find function 'xxx' in shared library` | 函数在另一个 DLL（ggml 与 ggml-base 分家） | 绑定里换句柄；看第三节的导出分布 |
| 模型载入返回 null，日志无错 | 依赖 DLL 没解析到（`SetDllDirectoryW` 没调或顺序错） | 按第三节顺序装载 |
| 输出乱码或第二 token 起崩 | token 缓冲区被拷贝后释放 | 用 `koffi.alloc`，别传 TypedArray |
| 按值传参后行为怪异 | 结构体字段漏抄或顺序错 | 与钉版头文件逐字段对；跑 golden |
| Vulkan 首次极慢 | 着色器编译 | 属正常，热身放自检里 |
| 双卡机器速度只有一半 | 层被分到核显 | `devices` 指到独显 |
| 16 线程比 8 线程慢 | 超线程 | 线程数按物理核 |
| 宿主反复重生 | 模型或 DLL 与白名单不符、显存不够 | 看装载探针原因；连崩退避后提示用户 |
| 0xC0000005 且发生在载入或解码期间 | 在 `.async` 调用里用了 JS 回调 | 改成 worker_thread 上的同步调用（第四节） |
| 设备数组 / token 数组写完就崩 | 用了不存在的 `koffi.encode(ptr, offset, …)` 形式 | 改用 `koffi.array` 一次写入 |
| 宿主退出码 134，日志 `FATAL ERROR: Error::New napi_get_last_error_info`；纯 Node 跑冒烟却正常 | 用 `koffi.view` 把原生内存直接当 ArrayBuffer 读。Electron 的 V8 沙盒不许 ArrayBuffer 指向外部内存 | 用 `koffi.decode(ptr, koffi.array('float', n, 'Typed'))` 拷一份（15 万个 float 约 0.15 ms） |

## 九、换版检查单（复制到 PR 里逐项勾）

- [ ] build 号、SHA256SUMS、取包脚本三处一致
- [ ] 四个头文件与 `llama-abi.js` 逐字段核对，弃用函数已替换
- [ ] golden 测试全过，期望值未被"顺手"改动
- [ ] `smoke:llm`、`smoke:llm-host`、`smoke:llm-vision`、`smoke:llm-vision-host`、`smoke:llm-asr`、`smoke:llm-asr-host`、`smoke:llm-stack`、`smoke:ocr`、`smoke:listen` 全过（参数见 DEVELOPMENT.md 的「冒烟与基准」）
- [ ] 装前自测数字更新到 FAQ
- [ ] 模型白名单 SHA 更新，链接导入页链接有效
- [ ] 安装包内 DLL 清单核对（asar.unpacked 下只有需要的文件）

## 十、实现备注（从代码注释搬来的「为什么」）

代码里只留指针，数字与取舍记在这里。

### 后端选型与实测数字（registry.js）

- onnxruntime 系引擎只用一个执行提供器：WebGPU（Dawn on D3D12）。它一份代码覆盖 NVIDIA / AMD / Intel、什么都不用装，而且是微软还在推进的那个。DirectML 测过又放弃：维护模式，且拒绝 Kokoro 的 ConvTranspose。
- 量化（int8）图在 WebGPU 上比 CPU 慢 3–6 倍，所以听译标准档的引擎（SenseVoice / zipformer，都是 int8）在表里标成 CPU-only，不是「还没做」。高精度档换到了 llama.cpp 的语音槽（`llm-asr`），走 Vulkan；为什么不在 sherpa 里上显卡，见 `design/listen.md` §4。
- llama.cpp 家族走 Vulkan 不走 WebGPU；视觉槽、语音槽是同一套运行时的第二、第三个宿主进程（mtmd 分别做图像、音频编码器），与文本模型并存驻留。

| 引擎 | 样本 | CPU | GPU |
| --- | --- | --- | --- |
| OCR（ppocr，2026-09-07，RTX 4090 Laptop） | 整屏截图 | 1.95 s | 0.15 s |
| 朗读 Kokoro fp32 | 首块 / RTF | 573 ms / 0.235 | 111 ms / 0.044 |
| 文本 Qwen3-1.7B Q8_0 | 生成 | 22 tok/s | 210 tok/s |
| 视觉 PaddleOCR-VL-1.6 | 悬浮窗一块 | 2.1 s | 0.12 s |
| 语音 Qwen3-ASR Q8_0（2026-09-25） | FLEURS 一句（整链定稿延迟中位） | 0.6B，4 线程：0.85–0.9 s | 0.6B 0.12 s（引擎）；1.7B 0.42–0.65 s（整链） |

### 宿主框架（host-manager.js）

- 连崩退避：两分钟内三次崩溃 → 一分钟内不再重生，坏掉的原生库不会被紧循环反复拉起。只对选择加入的宿主生效；音频宿主的重启由会话自己决定（一次性重启），不走这里。
- 被我们 kill 但还没退出的进程记为「已丢弃」：它的 exit 仍以 expected 报出去让适配器收尾，但不再算活宿主；替换进程已起来之后才到的旧 exit 一律忽略。
- ready 之前就死：等 `spawn()` 的调用方必须收到崩溃，而不是干等 ready 超时。

### 音频适配器（engines/audio.js）

- 这里接管的是原来 `listen/audio-engine-manager.js` 自己做的引擎状态工作：模型载入计时、「这个进程到过 asr-ready 没有」、重启决策需要的退出分类、provider 与 sherpa 只写在 stderr 上的回退标记、语音自检。会话语义留在 manager。
- `STDERR_SETTLE`：sherpa 的回退说明走 stderr，与 IPC 回复不是一条管道，health 读它之前要等一拍让它落地。
- 换后端不重启：worker 丢掉已载入的语音，下个请求在新后端重建，会话不中断。

### llama 运行时（runtime/）

- **外来文字按普通文字分词**（2026-12-31）：模板自己的 `<|im_start|>` 要按控制标记读，原文里写的同样几个字不能，否则原文能冒充「这一轮说完了」。`plainFields` 给原文、系统提示、前文、术语加上一对非字符标记，`tokenize` 按标记切开，外来部分 `parse_special=false`。
- koffi 的 struct 与回调类型是进程全局的、不能重定义，同一进程第二次 `loadRuntime` 复用已注册的类型。注册的回调必须活过所有可能调用它们的原生调用，所以保留到进程结束。
- 符号先按声明的 DLL 绑定，找不到再翻别的：换版时搬了家的符号仍能找到，ABI 单测会点名它去了哪。
- 装载探针对整套 DLL 做哈希约 150 ms，每次宿主启动一次。
- 思考开启符的判定要**扫词表文本**，不能只看 control 属性：Qwen3 与 Hy-MT2 都把 `<think>` 当普通 token。
- PLaMo 翻译模型（2026-11-12 起，需 ≥ b12318：分词器 #30045、YaRN `truncate=false` #30206）不吃聊天格式，吃 PFML：`<|plamo:bos|><|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input[<|plamo:key|>lang<|plamo:val|>源]<|plamo:msg|>原文<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>目标<|plamo:msg|>`。没有指令文字，语言是字段，所以翻译栈把 `translate: {from, to, text}` 一路透传到 `renderPlamo`。我们分词不自动加 BOS，`<|plamo:bos|>` 写在文本里；`<|plamo:tag|>` 是 EOT，`isEog` 自然停。程序语言码映射到它的 53 种（`zh` → `zh-hans`、`zh-TW` → `zh-hant`、`jw` → `jv`，其余同名）；源语言是自动或不认识就不写，由模型自己判断；目标语言不在表里报 `LLM_LANG_UNSUPPORTED`，翻译源回 `skipFailureCount`，栈换下一个源且不记失败。自检与探针没有语言时用它自带的日英互译。与官方 jinja 模板逐字一致：沙盒 26 句手写提示词与经 `renderPlamo` 输出 26/26 相同。术语表字段已接（`translate.glossary`，放在 input 之前；带 `<|plamo:` 的词条丢掉；挑词与缓存规则见 `design/stack.md` §3）。上下文字段已接（`translate.context`，一个字符串，前文用换行连接，放在术语表之前；含 `<|plamo:` 的整段丢掉；来源与缓存规则见 `design/stack.md` §2）。
- 混元 MT（`renderHunyuan`，Hy-MT2 与 Hy-MT3 同一套聊天格式）：没有 system 角色，指令写在原文前面。Hy-MT3 读术语表和前文（2026-12-02，白名单 `promptFields`）：`translate.context` 写成 `[Background Information]` 块，`translate.glossary` 写成 `Reference the following translations:` 加每行 `X translates to Y`，依次放在指令之前；含 `<｜hy_` 的整段或词条丢掉。Hy-MT2 已归档，没有 `promptFields`，栈不给它这两个字段。实测数与选这种写法的原因见 `design/stack.md` §2、§3。
- 取消后上下文仍恰好持有已解码的 token（llama 会回滚被中止的 batch），前缀跟踪只在真正的解码错误时作废。
- **四段一起算**（`llama-lanes.js`，2026-12-29）：文本槽在独立显卡上开 4 条道（llama 的 sequence），每一步把各道的下一个 token 拼成一批解码，新来的提示词分块塞进同一批，谁先写完谁接下一段。空闲的 4090 Laptop 上 12 段英译中：Hy-MT3 187 → 525 tok/s，PLaMo 213 → 535；只有一段时速度和译文与以前一样（12/12 逐字相同），一起算时 12 段里 10–11 段相同，其余只差几个字，是批次不同带来的浮点误差。CPU 上 4 段一起只从 21.7 到 23.3 tok/s，瓶颈是内存带宽，所以 CPU 与核显（同样吃系统内存）都只开一条道；8 段一起总速度几乎不再涨。
- 四条道共用原来的 4096 格（`kv_unified`），显存只多约 10 MB。放不下时先丢闲着的道留的前缀，再让最晚进来的那段让位，等有空位把「提示词 + 已写的」重读一遍接着写，不丢字。开了多条道，llama 载入时会报两行「Flash Attention over K/V rows … disabled」，实测单段速度不受影响。
- 补词、图像、音频、载入、自检仍然独占，严格按先后，后来的文本不会插到它们前面。取消标志是一组：第 0 格停掉正在算的一切，第 1 + n 格只停第 n 道。一整批一起停滞只算一次停滞（`engine-policy.js`），否则一次卡顿就到 P6 的三次。几段一起算时单段的 tok/s 报空，不参与 P9。
- 文档翻译怎么知道能开几段：翻译结果带 `lanes`，只有内置模型在多条道上跑时才有。`use-document-run.js` 收到后把并发提到这个数，换成别的源答就退回设置里的数；用户设成 1 或关掉「并发」时保持逐段。
- 补词请求（`session.compose`，2026-11-25；规则与实测数在 `design/renderer.md` 第 1 节）：不走采样链，每一步自己读 `llama_get_logits_ith` 取贪心结果和它的把握分（softmax）。带 `fragment` 时先「退回再强制拼出」：只在文本和剩下部分一致的 token 里挑，把握分在这些 token 里重新归一。程序现在只在打完空格后用它猜下一个词（`fragment` 就是那个空格）；补半个词交给了 Windows 打字预测，但引擎照样能拼任意片段。任何一步低于 `minProb` 就停，`stop: 'unsure'`，被拒的那个 token 的文本放在 `stopPiece`，调用方据此判断最后一个词有没有结束。全词表文本第一次补词时建一次（15 万 token 约 75 ms）。logits 要拷一份再读，见第八节。
- 设备选择：`gpu` 指「一块显卡」——显存最大的独显，没有独显才用核显；从不用 llama 默认的「层摊到所有设备」（双卡笔记本会把一半模型放到核显上）。
- GPU 自检掐表取第二次生成：第一次要付流水线 / 着色器编译。视觉自检同理，固定图跑两次计第二次。探针里被取消的解码在 llama 眼里是错误，那是机制在工作不是故障。
- worker 里 `mtmd_helper_log_set` 与 `llama_log_set` 挂同一个回调，否则每张图的提示词会打到 stderr。
- 视觉引擎 **GPU-only**（2026-09-14 拍板，另见第一节）：CPU 上编码器要好几秒，整屏缩放后的图又超尺寸上限，所以显卡关着时引擎在 1.7 GB 的包被载入之前就让位。
- 视觉对话格式按包里的 `visionFamily` 认（没有才退回架构名），每种格式自带默认任务和「答案带不带行框」；自检对不带行框的格式只看读没读出字。目前两种：`paddleocr`（默认 `Spotting`，带行框）；`minicpm-ocr`（2026-11-20 起，需 ≥ b11901：MiniCPM-OCR 1.0，ChatML + 关掉的思考块，任务 `Text Recognition` / `Table Recognition`（OTSL）/ `Formula Recognition`（LaTeX），不带行框）。MiniCPM 的架构名是通用的 `qwen35`，所以它只在点名时生效。它没进白名单，程序里还用不上；沙盒实测与样本在 `F:\tt-mem\minicpm-ocr`（`RESULTS.md`），复测：`node scripts/smoke/smoke-llm-vision.js --model <MiniCPM-OCR-1_0-Q8_0.gguf> --mmproj <mmproj-model-f16-4x.gguf> --provider gpu --family minicpm-ocr`。
- 音频：`mtmd_bitmap_init_from_audio` 接 16 kHz 单声道 float PCM。提示词里只放媒体标记，`<|audio_start|>` / `<|audio_end|>` 由 mtmd 按模型自己加（探针逐 token 核过），再手写一层就重复了。回复是「language X<asr_text>正文」，X 为 None 表示没有语音；贪心解码，回复上限取音频 token 数加 32。超过 60 s 的音频拒收：上游音频按 30 s 分块，超过约 2 分钟会没有输出（issue #21847，未修），听译按 VAD 切段，最长 18 s。
- 语音槽在显卡上载入时用 2 s 微弱噪声跑一遍热身：与其他显卡任务的首次预热撞在一起时，第一段定稿实测要 8 s。语音自检读固定句 `assets/asr-health.wav` 两遍、掐第二遍，读回的字错不超过两成才算通过。

### 主进程侧（llm/、policy/）

- 内置模型驻留一份，闲置五分钟卸载（P8）；视觉模型、语音模型是两个独立的媒体槽（`createMediaSlot`），各有自己的宿主、驻留、闲置计时与策略连击，不与文本模型互等。同一文件在同一后端上的载入会合并：听译会话开始时的预载与第一段定稿同时到，只载一次。
- 语音槽在 CPU 上最多 4 线程（核少的机器取核数一半，至少 2）：它和听译 worker 的草稿引擎同时在跑，8 线程反而更慢，数字见 `design/listen.md` §4。
- P6：连续三次停滞 / 超时后本会话让位，直到宿主重启或重新载入模型（两者都重置策略）。
- 白名单外的文件走开发者门：探针五步的原始报告写进该文件的试用日志，调用方也拿到同一份。
