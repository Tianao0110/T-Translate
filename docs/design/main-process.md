# 主进程平台层设计说明

代码：`electron/main.js`、`electron/state.js`、`electron/windows/`、`electron/platform/`、`electron/security/`、`electron/screenshot/`。划词翻译见 `selection.md`，听译见 `listen.md`。

## 1. 启动顺序与数据目录（app-paths.js、data-root.js、main.js）

- `applyAppPaths` 必须在 `require('./state')` 之前跑：electron-store 与 logger 都在第一次 require 时冻结路径。它只依赖 fs / path，日志行交回调用方（logger 还没起）。
- 打包版且安装目录可写 → 一切放在 `<install>\data`（设置、历史保险库、缓存、日志），Chromium 自己的存储重定向到 `data\browser`，顶层保持可读；安装目录不可写（Program Files 无管理员）或开发态 → userData 留在 Electron 默认（`%APPDATA%\t-translate`），只把 browser 子目录切出来。真 Electron 探针证实 Chromium 全部文件（含 DIPS / GPUCache / Local State）都跟 sessionData 走。
- 首次搬家从旧 userData 复制 config.json、translation-data.enc、旧缓存与三项浏览器数据（Local State、Local Storage、IndexedDB）。**`Local State` 不可少**：Windows 上 safeStorage 用保存在该文件里的随机密钥加密（密文 v10 前缀），DPAPI 只包住这把密钥；不带它，历史保险库与所有已存 API 密钥在新目录全部解不开（首轮真机漏了，用户历史被判 corrupt，靠沙盒副本恢复）。目标存在就不覆盖，二次启动是空操作，旧目录留给隐私页数据管理里的「清理旧数据」。Electron 每次启动都会重建空的 `%APPDATA%\t-translate`，空目录不算旧数据。
- 原地整理：Chromium 条目改名进 browser\（同卷 rename 即时完成），v0.4.6 的 data\ 子目录提上来，旧的 Caches\ 文件退休。
- `TT_USERDATA` 是开发 / QA 沙箱覆盖。
- 时区兜底（time-zone.js）：Electron 自带的 ICU 认不出较新的 Windows 时区 id（2026-10 在 ICU 78.2 上遇到「Alberta Standard Time」）时退回固定偏移、不算夏令时，主进程和渲染端的时间都差一小时：日志、历史记录、字幕文件名全受影响。main.js 第一件事就检查：ICU 解析不出时区、用户也没设 `TZ`，才用 reg.exe 读 Windows 时区 id，查表设 `TZ`。Node 在运行时改 `TZ` 会立即切换默认时区，之后启动的窗口和宿主进程都继承（真 Electron 探针确认渲染端随之正确）。表里没有的 id 记一行警告；ICU 认识以后这段自动不生效。
- 单实例锁：输掉的实例立即退出，它的 before-quit 不能碰启动探针计数；右键菜单「用 T-Translate 打开」的文件经 argv（冷启动）或 second-instance 转发，只认 installer.nsh 注册的扩展名（.pdf/.docx/.txt），也因此开发态的 electron.exe / main.js / --flags 永远不会被当成文档。
- 启动探针必须在第一个同步 tick、app-ready 之前跑：只有那时 `disableHardwareAcceleration()` 还有效。
- Windows 通知按 AppUserModelID 路由（`com.ttranslate.core`，须与 package.json build.appId 一致），否则打包版里渲染端的 HTML5 通知永远到不了通知中心。
- 退出：before-quit 先请主窗口把没落盘的东西存完（`platform/quit-flush.js`，最多等 1 s），再停原生钩子、销毁窗口；`win.destroy()` 不触发 `beforeunload`，2026-12-29 前退出前约 1 秒的历史会丢（沙盒复现过）。渲染端要赶在退出前存的，一律经 `src/core/quit-flush.js` 的 `onQuitFlush` 登记，别自己挂 `beforeunload`。Windows 关机没有 before-quit，靠 `query-session-end` 催一次；will-quit 关闭 T-Engine 的 utilityProcess（Electron 不会自动回收）；5 s 后强制 `process.exit`，uiohook 的原生线程可能拖住进程。
- 显示器拔掉时把落在上面的主窗与悬浮窗搬回有效显示器。

## 2. 崩溃守卫与安全模式（crash-guard.js）

- 启动探针：electron-store 里的脏标记，启动时置位，存活 60 s 或正常退出时清除；下次启动仍在就是上一次没活到稳定（崩溃、强杀、启动卡死），连续失败计数 +1，到 3 次进安全模式（关硬件加速、不预热原生模块）。一次健康运行全部归零。故意退出也算健康，哪怕很短。
- 渲染进程自愈：`render-process-gone` 的异常原因（crashed / oom / launch-failed / integrity-failure / abnormal-exit）就地 reload，3 分钟滑动窗口内最多 3 次；超过交给各窗口的放弃回调——主窗口重启整个程序直接进安全模式（计数预置到阈值，pending 保持 false，重启本身不再加一次失败）；悬浮窗直接关闭，用户从托盘重开一个新的。`clean-exit` 与 `killed`（系统或用户）不重载。
- 不 require electron、全部依赖注入：vitest 下 CJS 的 `require('electron')` 会拿到真包（别名 mock 只覆盖 ESM）。

## 3. 日志（logger.js）

- electron-log，按天轮转、5 MB 上限、留 7 天；模块加载时就配好目录（`app.getPath` 在 ready 前可用，等 ready 会把启动期日志全丢进默认的 main.log）。
- Error 的 message / stack / code 都是不可枚举属性，`JSON.stringify` 把每个 Error 渲染成 `{}`——日志文件曾满是它，一条崩溃都诊断不了；对象整体 `{}` 时也退回运行时描述。
- 文件名用本地日期而不是 `toISOString`（UTC）：UTC 以西的机器傍晚就滚到「明天」的文件，里面的时间戳却是本地。
- 无痕模式文件层只留 error：常规 info/warn 描述用户在做什么，模式承诺不留这种痕迹；渲染端经 `logs:write` 来的行走同一传输，同受限。
- 写入前过滤 API 密钥 / bearer token（特定模式先于通用 key=value）。

## 4. 开机自启、更新、旧键清理

- 开机自启（login-item.js）：Electron 把 HKCU Run 值放在 AppUserModelId 名下，只读写那一个名字。v0.3.7 之前没设 AUMID，旧项在 Electron 默认名 `electron.app.T-Translate` 下，`getLoginItemSettings` 看不见；v0.4.7 的补回逻辑又写了一条 → 登录时起两次，第二实例把窗口拉出来。Node 没有注册表 API，用每台 Windows 都有的 reg.exe 查/删旧名，一次性，标记存 `settings.startup.runEntryMigrated`；每次启动只补缺失的项——重写已有项会重置用户在任务管理器里设的「已禁用」。
- 更新器（auto-updater.js）：electron-updater，blockmap 差分、SHA512、可续传、NSIS 静默安装；下载由关于页触发，但已下载的更新在用户不点安装直接退出时也会应用。`disableWebInstaller` 置 true，否则每次下载都告警。GitHub 的发布说明是 HTML，关于页只画纯文本。`TT_UPDATE_CONFIG` 让未打包的探针指向本地 feed。
- 更新缓存在 `%LOCALAPPDATA%\t-translate-updater`（装过的安装包 + 下载好的更新，可到 400 MB），真卸载时不管留不留数据都删，更新过程中不删（2026-12-29）。NSIS 的坑：「所有用户」模式下 `$LOCALAPPDATA` / `$APPDATA` 指向 `C:\ProgramData`，动用户目录前要先 `SetShellVarContext current`，统一走 `removeUserFolder`。卸载选「不保留数据」删 `%APPDATA%\t-translate` 也走它：安装目录不可写时（比如装在 Program Files）数据就在那里；同机的开发版也用这个目录，会一起删掉。
- 退休设置键（store-cleanup.js）：渲染端迁移只从内存副本里删旧键、回写时只写子桶，死键在 config.json 里躺了几年；一次性删除，幂等。`state.js` 里 glass → floatingWindow 的键改名同理。默认值里不再播种 providers / connection 两个退休桶：播种会在每次全新安装上重建幽灵键，渲染端迁移再永久带着它们。

## 5. 窗口（window-manager.js、tray-manager.js、menu-manager.js）

- 每扇窗都 `hardenWebContents`：preload 跨导航仍挂着并暴露 `secureStorage.decrypt`，被导航到攻击页面就等于把密钥桥交出去，只允许自己的页面（file:// 或开发服务器）；`window.open` 只放行 http/https 到 `shell.openExternal`，否则注入的 `window.open` 就是「让系统运行这个」（file:// 指向 exe、UNC 路径、ms-msdt: 之类）。与 open-external IPC 处理器同一份白名单（`security/url-policy.js`）。
- 悬浮窗关闭先淡出再关（`platform/window-fade.js`，约 0.13 s，2026-12-29）：Windows 不给透明无边框窗做开关动画。淡出期间重复调用不理会，窗口中途被销毁就停。
- 主窗：关闭即隐藏，托盘的退出才真退（`runtime.isQuitting`）；位置用 `displayHelper.ensureBoundsOnDisplay` 防止显示器拔掉后落在屏外。v0.3.3 之前存的是 `getPosition()` 原样的 `[x, y]` 数组，读侧取 `.x/.y` 得到 undefined，每次启动都居中——两种形态都接受。拖动和缩放每帧都来事件，位置去抖 300 ms 再写，关窗时立刻写。
- 悬浮窗：`backgroundThrottling: false`（失焦时刷新循环必须继续）；`WDA_EXCLUDEFROMCAPTURE` 让 OCR 不把自己的覆盖层读回来，用户可选允许被截取；`getNativeWindowHandle()` 返回的是**装着 HWND 的 Buffer**，直接交给 koffi 的 `void*` 传的是 Buffer 的地址，Win32 拿到假窗口每次都返回 false（实测 IsWindow(buffer) false、IsWindow(decoded) true），必须 `koffi.decode` 出句柄。不再有 `setDisplayMediaRequestHandler`：v0.4.1 前听译经 getDisplayMedia 抓系统音，要申请屏幕源再立刻停掉视频轨；现在原生 WASAPI，程序不再为音频申请屏幕捕获。边界持久化去抖 300 ms：手动标题栏拖动每帧 setBounds，同步写盘 60 次/秒会卡。Windows 上失焦可能丢置顶 z 序，blur 时重设，保持默认 `floating` 级、不升到 `screen-saver`（会压住用户其它钉住的工具）。ESC / Space 在渲染端处理（知道 UI 优先级：历史面板 > 散落面板 > 关闭，并做子窗清理），主进程故意不加 before-input-event 快捷键。关闭时收割所有子面板窗口（它们是没有父窗的置顶孤儿）。
- 截图窗：跨所有显示器的并集矩形，`enableLargerThanScreen`，`screen-saver` 级置顶（临时覆盖层，允许）。
- 托盘：Windows 先发 click 再发 double-click，单击延迟 300 ms，真正的双击能取消它再触发划词开关。划词项用普通菜单项而不是 checkbox：checkbox 让 Windows 给每一行预留勾选列，是菜单看起来松散的唯一原因；托盘图标（右下角绿点）与提示已经表明状态。标签跟随 `settings.interface.language` 变化，无需额外 IPC。
- 菜单：主窗口无边框、从不显示菜单栏，所以应用菜单**只为快捷键存在**（Ctrl+Q、编辑角色、缩放、F11、Ctrl+,），没有快捷键的项永远点不到——v0.5.2 删掉了「置顶」勾选（主窗口没有置顶按钮，对应的通道 2026-12-21 删了）和帮助三项。文字经 `main-i18n`，`menu.ok` 是原生对话框的按钮文字，不是菜单项：v0.5.1 清理菜单键时把它当无用键删了，安全模式提示框的按钮于是显示成 `menu.ok`（`t()` 缺键时静默返回键名）。v0.5.2 恢复，并加 `tests/unit/main/main-i18n-keys.test.js` 扫全部调用点；同一条单测还抓出 `floatingWindow.windowNotFound` 从来没进过表。
- 拼写检查与右键菜单（`spellcheck.js`）：Electron 42 在 Windows 上的 Chromium 拼写检查走的是系统拼写 API（ISpellChecker），**不需要任何词典文件**；Hunspell 只是它给「Windows 没装的语言」准备的备胎，备胎会去 Google CDN 下词典。所以启动时把词典下载地址钉死到 `http://127.0.0.1:9/`：装了的语言照常标红，没装的语言在本机连接被拒、什么都不标，没有一个字节出机器，离线模式不必另开例外。实测差分：英文（装了）错词全标且磁盘上找不到 .bdic，德语（没装）只有一次本地失败的下载。冷启动时即使对装了的语言 Chromium 也会先发起一次 Hunspell 下载再发现平台支持，所以死地址不能省。语言取 `app.getPreferredSystemLanguages()` 与 `availableSpellCheckerLanguages` 的交集（先精确标签再基础语言，空则 en-US）——后者是 Hunspell 的 57 种语言表，不是系统装了什么的清单，`setSpellCheckerLanguages` 对表外的码会抛。右键菜单只挂主窗口的可编辑区（经 `web-contents-created` 挂、按 `windows.main` 过滤，主窗口重建也不漏），建议最多 5 条、「添加到词典」写的是 sessionData 下的 Custom Dictionary.txt。渲染端只给源文框打开 `spellCheck`，译文框保持关闭。验证时的坑：只用 `insertText` / CDP 塞文本、不跟真实按键，冷启动下 Blink 不一定会去检查这段文字，看起来像「不标红」；逐键敲几个字再看就稳定。验证法：独立 Electron 脚本 `require` 这个模块、加载 `build/index.html`，把 `Menu.buildFromTemplate` 包一层只记录模板并把 popup 置空，从 `context-menu` 参数读 `misspelledWord`，不弹任何原生界面、不截整屏。

## 6. 截图（screenshot/）

- 先 node-screenshots（原生、逐显示器、快），退回 desktopCapturer（单张拼接缩略图）。node-screenshots 版本不一：有的暴露属性有的是方法，`read` 两者兼容。
- **先裁再压**（2026-12-21）：截取时只留每块屏的原始像素，选好区域后裁出那一块再压成 PNG。以前每块屏先整张压一次再解码裁剪，4K 屏约 150 ms，期间主进程卡住；悬浮窗自动刷新每个间隔也付一次。原始像素比 PNG 占内存（4K 约 32 MB 一块屏），选完或取消就释放。截取结果是原生对象，过不了 IPC，`screenshot:capture` 只回布尔值。
- 坐标空间：渲染端给的 `bounds` 是逻辑坐标，node-screenshots 在 Windows 上返回物理像素；先按逻辑坐标找到 Electron 显示器，再用 `screen.dipToScreenRect` 换成物理矩形，按重叠面积最大认 node-screenshots 的显示器（`monitor-match.js`，截图与悬浮窗区域抓取共用）。
- 悬浮窗区域抓取（`captureRegion`）：混合 DPI 下 `逻辑中心 × scaleFactor` 不是全局物理坐标，会选错屏；`nativeOrigin` 文档只保证 X11 可用，不用它；换算有一两个像素的取整误差，所以比重叠不比相等。裁剪尺寸下限 1 px：横跨显示器的窗口能退化成 0 尺寸 → 空 nativeImage → 不透明的「截图失败」。
- 多 GPU：desktopCapturer 有时只返回一台显示器却当成全部，面积比或宽高比对不上就按宽高比猜是哪台显示器再裁。
- ESC 取消经 `globalShortcut`，选区窗关闭时注销；`close()` 是异步的，连续截图时旧遮罩的 `closed` 可能晚于新遮罩出现，所以注销 Esc 与清空 `windows.screenshot` 都先确认当前遮罩还是自己。截取失败、抛错或裁剪出错时经 `restoreMainWindow` 恢复主窗口（规则见 `design/ipc.md`）。气泡模式把结果发给主窗口后台处理（主窗口未创建时先建再强制隐藏，否则 ready-to-show 会弹出来），`screenshot-captured-silent` 是字面量通道名（跨版本兼容）。
- **贴图**（`pin-windows.js`，截图翻译输出的默认档）：裁出的图钉成原位、原大的置顶窗口，图只在内存里（主进程一份供右键复制，贴图页面一份显示），不写盘、不随重启恢复。最多 8 张，再钉关掉最早的一张。窗口尺寸在 Windows 上做不到逐像素精确：默认 `thickFrame` 让 x 偏左约 6 px，关掉后构造出来的窗口仍比请求大几个物理像素（175% 下 400×150 成了 706×272），`setBounds` 之后还多 2 px——所以窗口用透明的，页面把图按「自然尺寸 ÷ devicePixelRatio」画在左上角，一个图像像素对一个设备像素，多出来的边透明；让图跟着窗口拉伸会发虚。拖动不用 `-webkit-app-region`（透明窗上失效，且吞掉右键与之后要用的单击），页面自己跟踪指针、主进程按钉住时的尺寸 `setBounds`，每帧重传尺寸会在分数缩放下越拖越大。右键（复制当前显示的内容后关闭）与 Esc（不复制）挂在入口文件的 window 上而不在组件里：渲染出错时也关得掉；渲染进程死掉的贴图直接销毁，10 秒内没报告图已画好的贴图丢弃。按在贴图上不算划词手势（`isPointInPins`），不看焦点：贴图恒在置顶层。
- **贴图页面**（`components/PinWindow/`）：图画好后显示窗口，再识别 + 翻译一次（`pipeline.js`）：OCR 引擎、目标语言、同语言处理都由主进程从设置里随 `pin:get-init` 给出，同语言规则与划词窗的截图路径一致（`resolveSameLanguageTarget`），失败一律变成 `{ error }` 不抛。识别翻译中显示原图加角落转圈；成功后译文层直接盖上（不透明——半透明会把原图的字透出来，读不清），单击切回原图；失败时停在原图加红色角标，单击看错误原因。只有真翻译过的才进历史（`pin:add-to-history` 转给主窗口，与划词窗同一条 `add-to-history`，无痕模式由主窗口的 store 拦）。右键复制按当前显示：原图状态复制主进程存的那份原图（逐像素），译文状态由主进程 `capturePage` 截图片框那块（截前给根元素加 `pin-capturing` 藏掉边框与角标，等两帧再截）；拼两张图的方案用户提过，没做。开发态 StrictMode 会把挂载 effect 跑两遍，识别翻译用 ref 守成只跑一次，否则每张图都识别翻译两遍。窗口 `sandbox: false`：preload 要 require `preloads/stack-bridge.js`（与划词窗相同）。
- **译文贴回原位**（第 3 步）：识别结果带坐标且框落在图内时（`resolveDisplayMode('scattered')`，粒度沿用悬浮窗：审过的段落按段、词堆按词），逐块翻译（并发 2，同语言判断一次批量），全部翻完才一起盖上；没坐标（视觉模型）或框对不上图时退回整段覆盖。每块是一块同色底盖住原文：背景取文字框外 3 px 边带的主色、字色取框内离背景最远的那批像素（`patch-colors.js`，在页面里从截图取样，任何带坐标的引擎都适用；PP-OCR 自己也估了颜色但在识别宿主出口丢掉了，没去改宿主）——这是从图像来的数据色，不走主题令牌。字号在「原文行高（原始行框高度的中位数）× 0.85」以内二分取能放下的最大值，最小 8 px；还放不下就截断、悬停看全文。**不往下长、不挪位置**：试过放不下就往下长再用 `pane-layout` 防重叠，长出来的块会盖住旁边保留原图的内容，挪开又会露出自己的原文——悬浮窗的卡片能挪，贴图的块必须钉在自己的原文上。已是目标语言或无需翻译的块不盖，保留原图像素：重画同一段字，字体不同、还可能被截一个字。个别块翻译失败时那块留原文，全部失败才进错误状态。
- **划词复制**（第 4 步）：译文贴片与整段译文本身就是文字；原图上铺一层透明的识别行（每行按行框放，字号取行高、`scaleX` 拉到行宽，选中时只看得到高亮），译文状态下没被贴片盖住的行（已是目标语言、翻译失败的块）也铺上，所以两种状态都能选到画面上的每一段字。按在文字上拖是原生选字，按在别处拖是移动窗口——字很密时从行与行的空隙拖。单击等 250 ms 再切换原图 / 译文，第二下按下就取消（双击留给停靠，用户 2026-10-01 定：双击不选词、单击慢一拍换画面不闪）；第二下按下时 `preventDefault`，挡掉原生双击选词与三击选段。元素按识别引擎的段落顺序排（块内从上到下）：只按纵坐标排，两栏并排时拖选会跨栏交错；表格的单元格顺序仍取决于引擎的版面结果。复制自己拼文本（`copy` 事件里一个元素一行）：绝对定位的元素被浏览器序列化成一整串、行间没有换行。Ctrl+C 走 Chromium 原生快捷键，没有挂菜单也能用（真机经调试协议派发按键验过）。
- **缩放**（第 5 步，用户 2026-10-01 定：滚轮 + 拖边框，「太多会阻挡视野」）：整张贴图（图、贴片、透明文字层）用一个 `transform: scale` 缩放，窗口经 `pin:set-bounds` 跟着改尺寸，主进程记下新尺寸供之后拖动用。用 transform 不用重排：字号适配与文字层的拉伸都按原始尺寸算一次，缩放时不重算，选字照常命中。滚轮以光标为中心（光标下的内容点缩放前后在屏幕上不动），倍率 `exp(-deltaY × 0.0015)`——鼠标一格约 1.16 倍，触控板的小步也连续；范围 0.25–4 倍，且短边不小于 16 px。滚轮被缩放占用，整段译文过长时只能拖滚动条或把贴图放大来看。边缘 6 px 内是调整大小（光标随之变），等比缩放、对边或对角固定，优先于选字与拖窗。连续滚动时 `window.screenX` 跟不上还没落地的 setBounds，锚点按页面自己记的上一次请求的窗口位置算。边框的粗细按缩放反向除掉，始终 2 px；右键复制「当前显示」时截的是缩放后的样子。
- **停靠**（第 6 步，用户 2026-10-01 提出并定：双击缩小贴到最近的左 / 右边、悬停在旁边放大、移出收回、再双击复原）：页面记下停靠前的位置与缩放，按「最长边 120 px、短边不小于 24 px、不比当前大」算缩略图大小交给主进程；贴哪边、排第几、预览开在哪由主进程定（`dock-layout.js`，纯函数有单测）——几张贴图要排成一列，只有主进程看得到全部。贴图中心在显示器工作区哪半边就贴哪边，同一边按停靠先后从上往下排，排满了最后的停在底边；复原或关掉一张，同一边的重排补位。预览用同一个窗口原地放大，不另开窗：放大到停靠前的尺寸（封顶工作区 60% 宽、90% 高），从缩略图朝屏幕中间长、上下挪进屏幕，所以预览总盖住缩略图——光标不会因为窗口变大而「离开」，移出预览才算离开。进入等 120 ms、离开等 250 ms 再动，光标掠过屏幕边缘或在边界上抖动不闪。停靠期间不能拖、不能滚轮缩放、不拉边框（主进程那头 move / resize 也拒），免得打乱队列；单击切换、选字、右键照常。验证时注意：调试协议的虚拟鼠标在窗口移走后仍算「在页面里」，要先移出页面再移进来才有进入事件，真实鼠标没有这个问题。
- **识别方式与整段呈现**（2026-10-02 用户试用后定）：贴图**先用本地识别**（rapid-ocr），`isUsableResult` 判读得清就用它（有位置、能逐段贴回、也快）；读不清才交给 OCR 设置里的引擎（视觉模型那时只能整段覆盖）。与内置视觉模型的智能分配不同：那边大图、多栏也升级到视觉模型，这里只在读不清时升级——贴图的价值在贴回原位。整段覆盖与错误不再用白底（用户嫌刺眼）：截图本身模糊作背景（放大 16% 的副本再 `blur`，糊边落在框外；`backdrop-filter` 在透明窗上边缘会透出桌面），上面一层按图的平均亮度选的深 / 浅遮罩与字色（图像来的数据色，不走主题），内容居中，字号 11–24 px 取放得下的最大值，再小就滚动；错误多一个图标。错误文案：认得出类型的走 `getShortErrorMessage` 的友好说法，认不出的显示原文——原来认不出的一律变成「操作失败：发生未知错误」，「去 LM Studio 加载模型」这类有用的话就看不到了；翻译服务在全部翻译源失败时只给笼统的「所有翻译源均失败 (…)」，现在多带一个 `detail` 放最后那个翻译源的原话，贴图优先显示它。2026-12-21 起 `error` 本身也以这句原话开头，其他窗口同样按真实原因归类（`design/stack.md` §2）。逐块翻译的「失败」只看需要翻译的块：符号和已是目标语言的块不算成功，否则一页里有个「>」就会把全军覆没判成部分成功、什么都不显示；部分失败时角落挂红色标记，悬停看原因。
- **预热**（用户试用嫌「截完图要等一会才出现」）：截图遮罩一出现、且输出是贴图时，`prewarm()` 先建一个隐藏的贴图窗口把页面加载好；确认选区时 `createPin` 直接拿它定位、交图（`pin:init` 推送；页面先订阅推送再 `getInit`，图先到还是页面先好都不漏），取消截图（Esc、遮罩里的取消、选区出错）就销毁它。不常驻，平时不多占内存。开发版实测确认选区到贴图出现：预热好时约 80 ms，来不及预热时约 1.1 s。同一时刻识别引擎也按识别语言建好会话（`ocrEngine.warmFor`，识别引擎空闲 3 分钟会关掉，见 `design/ocr.md` §2）。
- **动画**（用户试用嫌缩放一格一跳、双击停靠「突然闪现过去，没告诉用户去哪了」）：窗口位置、尺寸与内容缩放由页面逐帧一起插值（缓出），每帧经 `pin:frame` 让主进程 `setBounds`。滚轮约 110 ms，连续滚动时从动画当前状态接着走、目标累加；停靠与复原约 220 ms，悬停放大与收回约 160 ms；拖边缩放与拖动跟手，不加动画，开始时打断进行中的动画。主进程只算位置不再直接挪停靠的窗口：`dockPin` / `peekPin` 返回目标、`undockPin` 只清登记，同一边补位改为给各贴图发 `pin:slot` 让它们自己动过去（正在预览的那张只记下新位置）。`pin:frame` 在停靠时也放行，拖动与拉边仍拒。

## 7. 安全层（security/）

- 系统加密只有一个入口（`security/os-crypt.js`，2026-12-28）：只用 safeStorage 的异步接口，同步那套在 Electron 46 删除。新旧接口用同一把钥匙，密文互相能读，不用迁移，装回旧版也读得出。三个坑：①`isAsyncEncryptionAvailable()` 初始化后总是回答「可用」，所以 `available()` 自己加密再解密一次才算数，没通过不记住、下次再试；②解密失败分两种，「暂时不可用」带 `CRYPT_TEMPORARY`，历史保险库按「读不出来」处理（重试、拒绝覆盖），不隔离；③异步之后先后顺序不再天然成立，慢的保存会盖掉后来的清空，所以保险库、文档进度、密钥 IPC 都经 `platform/serial.js` 排队。加密器热起来之后，保存仍在收到消息的那一轮里写完，退出时不会半途而废。
- 密钥保险库（secure-vault.js）：os-crypt 解密 + 离线门 + 访问审计合一。离线模式直接禁止解密所有在线服务的密钥前缀（provider_* 在线源、ocr_*、tts_endpoint_——外接朗读端点即便在 localhost 也是网络服务），承诺「不发请求」时连凭据都不可读。`OCR_SECRET_FIELDS` 与渲染端 `src/ocr/ocr-key-vault.js` 必须同步。残留的 `***encrypted***` 占位符说明加密副本已丢，置空让翻译源在密钥检查处失败而不是把占位符发出去。
- 审计（secure-audit.js）：从 IPC 层抽出，栈内解密与 IPC 共用一条轨迹和爆发告警（60 s 内 > 15 次非批量解密），否则最大的消费者（栈内）审计看不见。设置页加载、栈启动/重载、OCR 配置加载是合法的批量扫描，记录但不计入告警；告警 5 分钟一次。
- 历史保险库（history-vault.js）：DPAPI 加密，密文绑定 Windows 用户账户。能读不能解密的文件是损坏或别的账户的副本：改名 `.corrupt-<ts>` 隔离而不是覆盖，从空开始。保存写临时文件再 rename，原子。文件在但**读不出来**（杀毒软件等占用，2026-12-21 修）是另一回事：以前任何读错误都当成「没有历史」，随后被空的覆盖。现在每 300 ms 重试、共 5 次，仍读不出就记 `unreadable` 并**拒绝保存**，这次运行的新记录只留在内存，旧文件不动；主窗口提示一次。门放在 vault 里而不是渲染端，任何调用方都覆盖不了。
- 文档翻译进度（`security/doc-progress.js`，2026-12-21）：每份文档一个加密文件，放 `<userData>/doc-progress`，读写沿用历史保险库那套（DPAPI、原子换入、解不开就隔离）。文件名是指纹的 sha256，文档名不会露在磁盘上。每次启动按修改时间清掉超过 7 天的，隔离下来的坏文件一起清。
- 离线判定只有一份（privacy-gate.js）：曾长出三份复制（更新器 IPC、音频包管理器、OCR 缺口），绝对的承诺不能逐个调用点拼写。
- url-policy.js 是纯函数，不 require electron，可单测。

## 8. 全局状态（state.js）

electron-store 是跨进程配置的唯一真相，渲染端经 IPC 读写；Zustand 存 UI 状态并把相关切片镜像进 store。主进程只读 store，永不用 executeJavaScript 往渲染端塞东西。`runtime.safeMode` 是启动期决定，`windows` 是带 getter/setter 的窗口引用代理。

**默认设置只有一份**：`electron/shared/settings-defaults.json`。用 JSON 是因为主进程（CommonJS、不打包）和渲染端（ESM、Vite）都能直接读；放在 `electron/` 下是因为 `src/` 不进安装包。主进程经 `electron/shared/settings-reader.js` 的 `settingsBucket(settings, 名字)` 取一栏（没存过、空串、null 都落回默认）；设置页的 `DEFAULT_SETTINGS`、划词窗、文档翻译、朗读直接引用。改默认值只改 JSON。几个看名字猜不出的键：

| 键 | 含义 |
| --- | --- |
| `translation.sameLanguageBehavior` | `original`：原文已是目标语言时原样显示；`swap`：中英互换（旧行为）。划词窗、悬浮窗、贴图共用 |
| `translation.sourceLanguage / targetLanguage` | 由翻译 store 拥有、`stores/sync-to-electron.js` 镜像过来，设置页的 `DEFAULT_SETTINGS` 不含它们 |
| `floatingWindow.displayMode` | `auto` 按版面几何判断，`scattered` / `unified` 固定散点 / 整段 |
| `floatingWindow.captureVisible` | 关 = `WDA_EXCLUDEFROMCAPTURE`，截图和录屏看不到悬浮窗，识别也不会读到自己 |
| `selection.stickyViaCapsLock` | CapsLock 亮着时跳过图标直接出译文；`stickyWarningShown` 记首次提醒已看过 |
| `selection.rainbowWindow` | 三个主题统一用彩虹皮肤；关 = 跟随主题 |
| `llm.pack` | 内置翻译源跑的白名单模型包；`allowUnlistedModels` 放开白名单外的文件，`trialLogText` 让试跑日志带文字 |
| `ocr.modelTier` | `standard` 随包小模型，`high` 可下载的高精度模型，改了立即生效 |
| `ocr.llmModel` | 空 = 用服务器当前加载的模型 |
| `aiActions.longFormChars` | 多长才出「总结」按钮；拉丁文字的词数门槛由它推出（`src/config/ai-actions.js`） |
| `tts.voiceByLang / endpoint.hasKey` | 语言 → `包:音色`；`hasKey` 只记录存过 key，key 本身在保险库 |
