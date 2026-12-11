# Surowan - 20261211 动画 Sticker 改用随包安装的 Lottie 渲染器

## 背景

动画 Sticker（TGS，即 gzip 压缩的 Lottie JSON）没有缩略图时，要先渲染出一帧静态图再交给视觉模型。原来的做法是启动 Python 包 `lottie` 自带的 `lottie_convert.py`，渲染出 SVG 再交给 sharp。这样宿主机安装除了 Node.js 和 FFmpeg，还必须装 Python、pip 和 python-lottie。Docker 镜像也为此装了 `python3-pip`，并执行 `pip install --break-system-packages lottie`。

目标是让服务端最终可以用一条 `npm install -g` 安装，ffmpeg/ffprobe 仍由用户自己装。Lottie 是这条路上唯一必须带 Python 的依赖，所以先把它换成随 Node 依赖一起安装的渲染器。

选型时用原型对比过两种方案：

- `@napi-rs/canvas` 自带 `LottieAnimation`（Skia Skottie）。它为 linux x64/arm64（gnu、musl）、macOS、Windows 提供预编译二进制，没有 install script。用 Telegram Desktop 仓库里 9 个真实 512×512 Sticker 渲染中间帧，结果全部正确：进程内约 0.1 s，一次性子进程约 0.3 s。
- `@lottiefiles/dotlottie-web`（WASM）也能出图，但默认从 CDN 拉 wasm，在 Node 里要改用 data URL 并配一个假 canvas，所以没有采用。

## 主要变更

### 1. 子进程渲染入口 `src/capabilities/media/lottie-render.ts`

Sticker 字节不可信，而 Skottie 是原生解析器，所以渲染仍放在子进程里：原生崩溃或卡死不会带走 Bot 主进程，也继续受 `runExternal` 的 30 s 超时与 abort 管理。入口文件只依赖 `node:` 内置模块和 `@napi-rs/canvas`，以后打包时可以直接作为独立入口。

```ts
const MAX_RENDER_DIMENSION = 1024;
// ...
  const scale = Math.min(1, MAX_RENDER_DIMENSION / animation.width, MAX_RENDER_DIMENSION / animation.height);
  const width = Math.max(1, Math.floor(animation.width * scale));
  const height = Math.max(1, Math.floor(animation.height * scale));
  const canvas = createCanvas(width, height);
  animation.seek(0.5);
```

- 子进程自己也用 `maxOutputLength` 把解压限制在 8 MiB。这个上限和父进程的 `MAX_TGS_JSON_BYTES` 互相注释，要求一起改。入口不引用项目模块，所以没有抽成共享常量。
- 原型发现，声明 `w/h = 100000` 的 Lottie 能正常加载，但 `createCanvas` 会失败。现在画布按比例缩到 1024×1024 以内，并且不放大。
- 帧选取从“父进程算 `floor((ip + op) / 2)` 再传 `--frame`”改成 `seek(0.5)`。测试确认它在 `ip` 非零时也落在播放区间的中点。

### 2. 调用方 `src/capabilities/media/image.ts`

`createLottieCommand` 改为 `[process.execPath, LOTTIE_RENDER_SCRIPT, input, output]`（`src/capabilities/media/image.ts:171`）。脚本路径跟随当前模块的扩展名，源码运行时指向 `.ts`，编译后指向 `.js`：

```ts
const LOTTIE_RENDER_SCRIPT = join(import.meta.dirname, `lottie-render${extname(import.meta.filename)}`);
```

- 删掉了 Windows 下的 `python -c runpy` 分支。
- 输出从 `representative.svg` 改为 `representative.png`。
- 父进程的 gzip 炸弹上限和 `ip/op` 校验保持不变（见 `agent-doc/devlogs/20260926-tgs-decompression-cap.md`）。
- `runExternal` 增加失败标签参数。argv[0] 现在是 Node 的绝对路径，原来的报错会变成 `/usr/bin/node failed with exit code 1`，既泄露宿主机路径，也看不出是什么失败了。现在报 `Lottie renderer failed with exit code N`，并且不带 stderr，因为它的输入不可信。

### 3. doctor

- `verifyLottie` 改用同一条命令。现在会检查输出文件本身是 PNG（`failOn: 'error'`）并真正解码像素；原来先 `.png()` 再检查格式，只能证明 sharp 重新编码成功了。
- `runDependency` 支持失败标签，以及可选地截取 stderr 尾部（最多 4 KiB）。只有 Lottie 探针开启 stderr 截取：fixture 是固定的可信输入，而在不受支持的平台上最可能出的错是缺少 `@napi-rs/canvas` 原生绑定，管理员需要看到原因。
- `src/platform/subprocess.ts` 的 `spawnProcess` 增加可选的 `stderr: 'pipe'`，默认仍为 `ignore`，现有调用方的行为不变。新增 `readBoundedOutputTail`。
- doctor JSON 输出里的 `lottie: true` 保持不变。

### 4. Docker 与文档

- 运行镜像删掉 `python3-pip` 和 `pip install lottie`，但保留 `python3`，因为 `guides/mcp.md` 写明了镜像为 stdio MCP Server 提供 Python 3。builder 阶段的 `python3 make g++` 与本次改动无关，保持不变。
- `apps/docs/content/{zh,en}/docs/guides/installation.md` 第 8 节的宿主机安装要求去掉了 Python。

## 验证

```bash
pnpm run lint
# exit 0
pnpm run check
# exit 0
pnpm test
# Test Files 630 passed (630); Tests 3488 passed | 2 skipped (3490)
git diff --check
# exit 0
```

新增与调整的测试：

- `test/media/image.test.ts`：
  - 纯色 Lottie 渲染成声明尺寸的 PNG，并且像素颜色正确；
  - `ip` 非零时渲染的是中点，而不是首帧；
  - 声明尺寸过大时被限制到 1024 以内；
  - 无效 Lottie 报 `Lottie renderer failed`，并且不留下输出文件。
  - 原有的取消测试（断言不会 spawn）继续通过。
- `test/doctor/dependencies.test.ts`：带标签的依赖失败只附带截断后的 stderr 尾部。

开发过程中，open-code-review 审过一轮。采纳的意见：错误标签、doctor stderr、PNG 校验、中点帧测试。“抽共享常量”没有采纳，改成互相注释。

未执行：

- 本机没有 Docker CLI，镜像构建（含 linux/arm64）交给 PR 上的 CI。锁文件里已经确认有 `@napi-rs/canvas-linux-arm64-gnu`。
- 本机没有 pip，没能和 python-lottie 的输出逐张对比。

## 提交

```txt
46856311 Render animated stickers with a bundled Lottie renderer
```
