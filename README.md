# 课程知识森林 Studio

这是一个以《人工智能原理》知识森林为起点的课程内容工作台。中间区域展示
Three.js 知识森林，右侧保留 OpenCode Agent 对话。Agent 管理课程数据；它不
负责前端交互或渲染代码。

当前已发布课程包括：

- 《人工智能原理》：23 个知识簇、603 个知识点，来自
  `D:\Project\AI_tree_course` 的已发布数据。
- 《软件工程》：9 个知识簇、35 个知识点，并包含 3 个可交互教学动画；由 Agent v2 流水线生成并发布。
- 《数据结构》：7 个知识簇、16 个知识点，并包含 12 个可交互教学动画。

## 数据与 Agent 边界

课程数据的唯一正式位置是仓库根目录的 `course-data/courses/`：

```text
course-data/courses/<course-id>/
├── course.json                 # 课程元数据
├── index.json                  # 知识簇、点位和轻量摘要
├── points/
│   └── <point-id>.json         # 单个知识点的完整内容
└── animations/                 # 可选；发布工具生成的沙箱动画包
    ├── manifest.json           # 类型、知识点绑定和资产哈希
    ├── runtime.js              # 已编译的独立 React 运行时
    └── runtime.css             # 已编译样式
```

课程导览会自动读取 `course-data/courses/` 下通过校验的课程包；新增课程无需修改
前端代码即可在列表中显示和切换。

OpenCode 在每个会话的暂存副本
`packages/backend/generated/course_agent_sessions/<conversation>/courses/`
中工作。后端校验成功的 JSON 变更后才会同步回 `course-data/courses`。生成的权限
策略只允许修改：

- `**/course.json`
- `**/index.json`
- `**/points/*.json`

它可以读取课程数据及会话说明，但不能编辑应用代码、配置或 Markdown，且
Shell、联网和交互式提问工具均被禁用。这样后续可加入课程创建、知识点生成和
内容维护 Skill，而不扩大 Agent 的文件系统权限。

## 首次准备

需要 Node.js 20+、Python 3.11+ 和已安装的
[OpenCode](https://opencode.ai)。安装项目依赖：

```powershell
cd packages\frontend
npm install
cd ..\backend
pip install -e .
cd ..\..
```

在根目录创建 `.env`，至少包含以下运行项（模型密钥请使用自己的值）：

```env
OPENCODE_ENABLED=true
OPENCODE_BASE_URL=http://127.0.0.1:4096
OPENCODE_PROVIDER_BASE_URL=
# 等待 OpenCode 返回 session.idle/session.error 的主动处理时限；等待用户确认不计时
OPENCODE_TERMINAL_TIMEOUT_SECONDS=3600
# 创建课程会生成大量内容和动画，使用独立的六小时主动处理上限
COURSE_CREATE_TERMINAL_TIMEOUT_SECONDS=21600
# 课程生成每条消息最多并发派发的 worker 数（整数 1–32，默认 10；非法值回退到 10 并告警）。
# 由 OpenCode 进程读取（opencode.sh / opencode-service.sh / opencode.ps1 都会加载 .env），修改后需重启 OpenCode。
COURSE_WORKER_CONCURRENCY=10
# OpenCode 1.18 不暴露工具参数流式进度；持续 pending 且 input/raw 为空超过该保守上限才中止
OPENCODE_EMPTY_TOOL_CALL_TIMEOUT_SECONDS=600
COURSE_DATA_DIR=course-data/courses
# Docker only: host-side absolute path to generated/course_agent_sessions
OPENCODE_COURSE_HOST_ROOT=

BACKEND_HOST=127.0.0.1
BACKEND_PORT=8000
# Comma-separated local frontend origins permitted to call the API.
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
VITE_API_URL=http://127.0.0.1:8000
# Optional: only set this when the browser must bypass the frontend /api proxy.
# The URL must be reachable by the browser, including browsers on other devices.
# VITE_WS_URL=wss://course.example.com

# 教材 PDF 导入（可选；下面是默认值）
# 上传的原始 PDF 和解析纲要保存在 generated/document_library，
# 不会进入正式 course-data 课程包。
DOCUMENT_LIBRARY_DIR=generated/document_library
DOCUMENT_MAX_UPLOAD_BYTES=104857600
# 在前多少页查找“目录”；目录较晚时可适当调大。
DOCUMENT_TOC_SCAN_PAGES=40
DOCUMENT_PARSE_TIMEOUT_SECONDS=180
# Windows 可填写 pdftotext.exe 的绝对路径；Linux/macOS 通常只需填 pdftotext。
DOCUMENT_PDFTOTEXT_EXECUTABLE=pdftotext

# local 使用 Poppler；mineru 使用云端；auto 在已配置 Token 时使用云端。
DOCUMENT_PARSER=local
MINERU_API_BASE=https://mineru.net/api/v4
MINERU_API_TOKEN=
MINERU_TIMEOUT_SECONDS=300
MINERU_MODEL_VERSION=vlm
# 章节结构第二阶段校验：off=完全本地，auto=仅在规则候选有歧义时调用模型，required=每次都要求模型提案
DOCUMENT_STRUCTURE_LLM_MODE=auto
# 可选；留空时使用 models.json 的 default
DOCUMENT_STRUCTURE_LLM_MODEL=
DOCUMENT_STRUCTURE_LLM_MAX_INPUT_CHARS=120000
DOCUMENT_STRUCTURE_LLM_MAX_OUTPUT_TOKENS=8000
```

在根目录创建 `models.json`，每个模型都需要完整的 `id`、`base_url` 和
`api_key`：

```json
{
  "default": "your-model-id",
  "models": [
    {
      "id": "your-model-id",
      "name": "Your Model",
      "base_url": "https://your-openai-compatible-endpoint/v1",
      "api_key": "your-api-key"
    }
  ]
}
```

模型条目还可以声明可选的 `limit`，形状与 OpenCode 自身的模型配置一致，
会原样写入生成的 OpenCode 配置：

```json
{
  "id": "your-model-id",
  "name": "Your Model",
  "base_url": "https://your-openai-compatible-endpoint/v1",
  "api_key": "your-api-key",
  "limit": {
    "context": 100000,
    "output": 10000
  }
}
```

上面的数字只是占位，请按模型厂商文档填写：`context` 是上下文窗口的
token 数，`output` 是单次输出上限，两者都必须是正整数，且 `output` 要小于
`context`。自定义的 OpenAI 兼容模型没有 token 元数据，OpenCode 推断不出窗口
大小：不声明 `limit` 时上下文会报告为 0，自动压缩也不会触发。创建课程的
内容生成阶段（G3）会在一个长轮次里持续累积上下文，因此建议为实际使用的
模型都填写 `limit`。

- 声明了 `limit` 时总是以声明值为准。
- 未声明时，`kimi-k2.5`、`kimi-k2.6`、`kimi-k2-0905-preview`、
  `kimi-k2-turbo-preview` 沿用内置的 `{"context": 262144, "output": 32768}`；
  其他模型不写 `limit`，项目不会猜测任何厂商的窗口大小。
- `limit` 不合法（缺字段、非正整数、出现其他字段、`output` 不小于 `context`）
  时会被忽略，按“未声明”处理；OpenCode 启动脚本会打印具体原因，并列出
  仍然没有 `limit` 的模型。
- 应用的模型配置界面不能编辑 `limit`，请直接修改 `models.json`；通过界面
  新增模型、或通过 `PUT /api/settings` 更新接口地址与密钥时，已有条目的
  `limit`（以及 `name`、`vision`）会保留。修改 `models.json` 后请重启
  OpenCode，让启动脚本重新生成配置。

`models.json` 与 `.env` 都被 Git 忽略，不要提交密钥。

教材扩充阶段使用的模型也从 `models.json` 读取。Moonshot/Kimi 使用 OpenAI
兼容配置，例如：

```json
{
  "default": "kimi-k2.6",
  "models": [
    {
      "id": "kimi-k2.6",
      "name": "Kimi K2.6",
      "base_url": "https://api.moonshot.cn/v1",
      "api_key": "sk-替换为自己的密钥"
    }
  ]
}
```

`id` 必须是当前 Moonshot 账号可用的模型名；如果账号开放的是其他 Kimi
版本，替换 `default` 和模型条目的 `id` 即可。密钥只放在本机被忽略的
`models.json` 或通过应用的模型配置界面填写。

## PPT 生成知识图谱

在右侧 Agent 面板点击 **PPT 生成图谱**，上传一份已按授课顺序排好、未加密的
完整 `.pptx`，最多 600 页。默认上传上限为 100 MiB，可由部署方通过
`DOCUMENT_MAX_UPLOAD_BYTES` 调整。旧格式 `.ppt` 可先用演示软件另存为 `.pptx`。
使用 PowerPoint 分节或清晰的编号章标题，可以帮助系统识别课程结构。

系统按幻灯片播放顺序提取标题、文本框、原生表格和讲者备注。有讲稿时结合它与可见正文理解课件，
缺少讲稿的页直接使用可见文字。Flash 提炼课程目标、章节和知识点，按主题与任务归并有连续关系的页面。
上传后可查看讲稿覆盖页数、来源页范围和学习目标，也可编辑纲要再创建课程。Flash 暂时不可用时，
可以检查规则纲要或重新识别。页码保留隐藏页所占位置，隐藏页内容会跳过。
图片型课件可先做 OCR，或转为 PDF 后使用 MinerU 解析。

PPTX 导入复用文档和课程接口。

- `POST /api/documents` 以 `file` 字段上传 `.pptx`，返回文档 ID。
- `POST /api/documents/{id}/parse` 提取课件证据并生成两层纲要，默认使用 Flash。
  请求体 `{"structure_model":"deepseek-v4-pro"}` 可生成单独的 Pro 版纲要。
  规则纲要可用 `{"retry_structure":true}` 重新识别。
- `GET /api/documents/{id}/outline` 读取纲要，`GET /api/documents/{id}/pptx-preview`
  读取总页数、讲稿覆盖页数、结构识别方式和提示信息。
- 在解析请求中传入 `{"chapters":[{"title":"章节名称","start_slide":1,"points":[{"title":"知识点名称","start_slide":1}]}]}`
  可修正纲要。章节和知识点可设置 `learning_goal`。修正后使用解析响应中的 `document.id` 读取结果和创建课程。
  既有课程会继续使用创建时绑定的版本。

课程生成继续使用现有 G2 知识点审核、G6 图谱审核和 G7 发布确认。

## 教材 PDF 创建课程

当前教材流程以“结构优先”为准：先从 PDF 目录恢复章节和教材知识点，再在
章节内部由 LLM 增加扩展点并生成内容。教材章节会一一对应最终知识簇，教材点
必须保留其顺序和归属；后续图谱阶段不能把教材点重新聚类到其他章节。

### 使用界面

1. 按“本地运行”启动后端、前端和 OpenCode。
2. 在右侧 Agent 面板选择 **上传教材 PDF**，选择一本可复制文本的 PDF。
3. 前端会自动上传并解析，显示章节数和知识点数；解析成功后点击
   **使用此教材创建**。
4. 课程创建会固定教材 `document_id` 和对应的 `textbook-<id>` 课程 ID，先进入
   G2 结构审核。审核通过后才会进行内容扩充、图谱装配和 G6/G7 校验。

上传、解析和课程创建是可重试的：同一 PDF 的重复上传会复用其 SHA-256 对应的
文档记录，恢复会话时也会继续使用原教材，不会把教材结构悄悄换成另一份文件。

### HTTP 接口验证

后端启动后，可以不用前端直接验证文档服务。以下命令适用于 PowerShell；把路径
替换为实际 PDF 路径：

```powershell
# 1. 上传（返回 id，例如 doc-012345...）
$uploaded = curl.exe -sS `
  -F "file=@D:\教材\深度学习.pdf;type=application/pdf" `
  http://127.0.0.1:8000/api/documents | ConvertFrom-Json
$documentId = $uploaded.id

# 2. 解析目录和知识点
curl.exe -sS -X POST `
  "http://127.0.0.1:8000/api/documents/$documentId/parse"

# 3. 查看规范化的两层纲要
curl.exe -sS `
  "http://127.0.0.1:8000/api/documents/$documentId/outline"
```

上传接口把 `Content-Type` 当作提示而不是文件真实性证明：空值、
`application/octet-stream`、`binary/octet-stream` 和 `application/x-pdf` 也可以上传，
但文件内容必须以 `%PDF-` 开头；明确声明为其他媒体类型的请求会返回 415。

三个接口的职责分别是：`POST /api/documents` 保存 PDF，
`POST /api/documents/{id}/parse` 提取目录并生成 `textbook-outline/1.0`，
`GET /api/documents/{id}/outline` 读取已经校验的纲要。解析尚未完成时读取纲要
会返回冲突错误；失败后再次调用 `parse` 可以重试。

### Poppler、本地解析和 MinerU

默认 `DOCUMENT_PARSER=local` 调用 Poppler 的 `pdftotext -layout`，只扫描前
`DOCUMENT_TOC_SCAN_PAGES` 页（默认 40 页），先查找“目录”标题，再识别编号目录项，
例如 `1`、`1.1`、`1.2`。目录中没有编号的条目（如“前言”“安装”“符号”或
“Bibliography”）会保留在保留章节 `chapter-0`（`number: "0"`）中，按
`0.1`、`0.2`……作为教材知识点；不编号条目集中在该保留章节内并保持彼此的目录顺序，
这是为了兼容当前两层结构，原条目的标题和页码仍会保留。
如果目录页码被 PDF 文本提取器拆到下一行，解析器会在列位置和页码顺序都吻合时自动合并。
Docker 镜像已经安装 `poppler-utils`；宿主机本地运行时请自行安装
并确认命令可执行：

```powershell
# Windows（winget）
winget install --id oschwartz10612.Poppler -e
pdftotext -v
```

```bash
# macOS
brew install poppler

# Debian/Ubuntu
sudo apt-get update && sudo apt-get install -y poppler-utils
pdftotext -v
```

如果 Windows 没有把 Poppler 放进 `PATH`，可以在 `.env` 中把
`DOCUMENT_PDFTOTEXT_EXECUTABLE` 改成 `pdftotext.exe` 的绝对路径，然后重启后端。
目录不在前 40 页时调大 `DOCUMENT_TOC_SCAN_PAGES`；大 PDF 还可以调高
`DOCUMENT_PARSE_TIMEOUT_SECONDS`。单个上传默认上限为 100 MiB，可通过
`DOCUMENT_MAX_UPLOAD_BYTES` 调整。

使用前端时，在 Agent 面板顶部点击 **MinerU 设置**。这里可以选择本地、在线
MinerU 或自动模式，填写 API 地址、Token、模型版本和超时时间；保存后下一次
PDF 解析立即生效，无需重启后端。Token 只会保存在后端 `.env`，界面始终只显示掩码。
Docker 部署需要保持 `.env` 挂载可写。留空 Token 会保留已有 Token；`auto` 没有 Token
时会回退本地解析。

也可以在 `.env` 设置 `DOCUMENT_PARSER=mineru`、
`MINERU_API_TOKEN`，随后重启后端。默认地址是 `https://mineru.net/api/v4`，
默认模型是 `vlm`，也可使用 `MINERU_MODEL_VERSION=pipeline`。
`DOCUMENT_PARSER=auto` 在存在 Token 时选择 MinerU，否则使用本地解析。
显式选择 MinerU 后的鉴权、网络或解析错误会返回明确失败，方便重试。

后端将超过 100 页的 PDF 按原页序拆成每段最多 100 页，最多 5 段并行调用 MinerU。
500 页会拆成 5 段，每段 100 页。每段先申请签名上传链接、上传 PDF、轮询结果，
再下载 Markdown 与结构化 JSON；全部成功后按原页序合并正文，并将内容块页码还原到原 PDF。
目录优先读取原 PDF 的文本层，以保留目录引导点和章节编号；没有可识别的文本目录时，
使用 MinerU JSON 按原 PDF 页码恢复目录。目录文字会做 Unicode 兼容归一化，
仍输出相同的 `textbook-outline/1.0`，
G2–G7 继续复用原流水线。原始结果保存在文档资料库的 `mineru-vlm/` 或
`mineru-pipeline/` 下，包括完整教材 `full.md`、`content-list.json` 和 `task.json`；
分段时，各段的原始 ZIP、Markdown、JSON 和图片保存在 `parts/part-0001/` 等子目录中，
合并后的 Markdown 引用对应子目录中的图片。100 页以内的原始 ZIP 仍直接保存为 `result.zip`。
任一段失败则整次解析报错，不生成部分合并结果；临时拆分 PDF 在解析结束后自动清理。产物
不会进入正式课程包。更换解析器时会重新解析，之后的同解析器请求复用缓存。
Token 仅保存在后端 `.env`；签名上传和下载请求不会携带 API 的鉴权头。

按照 [MinerU 当前在线文档](https://mineru.net/apiManage/docs)，精准接口单文件最多
200 页，200 MB。当前应用上传上限仍默认 100 MiB；更大的教材可调高
`DOCUMENT_MAX_UPLOAD_BYTES`，拆出的每段仍需满足云端大小限制。
`MINERU_TIMEOUT_SECONDS` 控制每段云端解析的总时限，默认 300 秒，排队较久时可调高。

MinerU 完成后不会直接把 Markdown 的一级标题当作章节。后端先读取原始
`content-list.json`，生成带页码和原文引用的 `structure-candidate.json`，再把候选
章节与只读的 `full.md` 标题映射成最终 `outline.json` 和 `material.json`。规则候选有
歧义时，`DOCUMENT_STRUCTURE_LLM_MODE=auto` 才会调用 `models.json` 中的模型提出修正；
模型只能引用原始块、调整候选标题和边界，不能修改 `full.md`、增加无证据章节或直接写入
最终目录。提案无法通过证据校验时解析会失败并保留原始产物，避免静默生成错误章节。
如果原始 Content List 完全没有可验证的章节证据，系统也会安全失败（不会让模型凭空猜章节）；
此时需要人工检查 MinerU 输出或调整解析配置后重新上传。已有旧缓存若没有
`structure-candidate.json`，首次读取会要求重新解析，以免继续使用旧的错误目录。

本次保底支持未加密、页面清晰、带中文“目录”标题及阿拉伯数字章节编号（如 `1`、`1.1`）
的 PDF 教材，目录需有可识别的页码，并位于 `DOCUMENT_TOC_SCAN_PAGES` 范围内。
按固定页数拆分会保留整本教材的页序，切点可能位于章节内部。扫描件能否恢复目录取决于
MinerU 的识别结果；无目录、模糊扫描件、特殊目录格式不在本次保证范围内。

本地 `pdftotext` 对扫描件、图片目录、复杂多栏排版、目录页码跨行方式特殊的 PDF 仍可能无法
恢复完整结构。此时接口会返回解析失败或漏项，可以先进行 OCR/版面转换，或切换
MinerU 再进入课程创建；不要把不完整的纲要直接当成正式
课程结构。

## 知识点视频 Demo

启动前后端后，进入 **《智能体（Agent）开发》→ 知识图谱 → 视频讲解**，从列表选择知识点。
阅读页可以播放片段并查看摘要和原视频时间范围。图谱的「视频讲解」菜单显示知识点覆盖率和视频时长覆盖率。知识点以至少关联一个已发布片段计入，视频时长按每条原视频上的区间并集累计。演示短片和清单随仓库提供，
本地展示可设置 `OPENCODE_ENABLED=false`。

清单位于 `course-data/videos/<course-id>/manifest.json`，包含原视频 ID、文件名、时长和
SHA-256，以及每个知识点的片段记录。`startMs` 和 `endMs` 是从对应原视频播放零点
计算的整数毫秒。上线时，调用方可把 `videoId` 对应到同一版本视频的云端 URL，
按该区间切片并嵌入 `pointId` 对应的知识点。

### 从原视频重新生成

准备 Python 3.11+，并让 `ffmpeg` 和 `ffprobe` 在 PATH 中可用。也可以在子命令之前
通过 `--ffmpeg` 和 `--ffprobe` 传入可执行文件路径。在仓库根目录建立独立的分析环境。

```powershell
python -m venv .venv-video-demo
$videoPython = ".\.venv-video-demo\Scripts\python.exe"
& $videoPython -m pip install -r scripts/requirements-video-demo.txt
$courseId = "textbook-5f72cad3a189b1a849aef7a8"
$video = Get-ChildItem -LiteralPath "E:\video" -Filter "第2节*.mp4" | Select-Object -First 1
$env:PADDLE_PDX_MODEL_SOURCE = "bos"
& $videoPython scripts/course_video_demo.py --course-id $courseId analyze --video-id lesson-2 --video-file $video.FullName --start-ms 490000 --end-ms 960000 --ocr-every 8
```

分析在 CPU 上使用 Whisper `small` 转写，并对抽帧使用 PP-OCRv5 mobile。首次运行下载模型
权重，后续复用本地缓存。`.tools/video-demo/analysis/` 中的 `candidates.json` 提供
候选区间、字幕和画面证据，可以据此复核切点。省略范围参数时分析整条视频。

确认要绑定的知识点和起止时间后，将记录填入与已发布清单相同格式的 JSON。`publish`
根据清单生成 MP4，并校验知识点、来源版本和片段时长。以下命令重建仓库中的演示片段。

```powershell
$plan = "course-data/videos/$courseId/manifest.json"
& $videoPython scripts/course_video_demo.py --course-id $courseId publish --plan $plan --video-dir "E:\video"
```

### 复核整节视频的覆盖率

从视频时间轴出发时，运行整节转写命令（以下以第 2 节为例）。已处理的转写分段会保留在
`.tools/video-demo/analysis/`，中断后可以继续。可以通过 `--ocr-evidence` 加载同一原片的
`ocr-*.json`，把关键画面的文字和字幕一起用于匹配。

```powershell
& $videoPython scripts/course_video_timeline.py --course-id $courseId --video-id lesson-2 --video-file $video.FullName --cluster-id chapter-2
```

`timeline.json` 包括按原片顺序排列的字幕、候选知识点和已发布区间。复核时按教学主题合并
连续讲解和实操，再把确认的区间及摘要写入发布清单。可让同一时间范围关联多个知识点。
本课程的发布复核记录见 `course-data/videos/textbook-5f72cad3a189b1a849aef7a8/coverage-review.json`。

## 导出课程交付包

从仓库根目录运行，使用已安装后端依赖的 Python 3.11+ 环境。

```bash
python scripts/export_course_delivery.py --course-id software-engineering --output .runtime/deliveries/software-engineering.zip
```

`--output` 可以指定一个新目录或 `.zip` 文件。交付包始终包含知识图谱和字段说明，
若有已发布的视频切片，脚本会自动打包，并生成可按视频查找知识点的 `video-graph.json`。
知识点的 `extendedUnderstanding` 字段保留课程阅读页的「拓展理解」内容块和原有顺序。

- `--ability-course-id` 追加指定的能力图谱，并在知识图谱写入 `abilityGraphId`。
- `--question-bank-id` 从指定题库导入仅引用当前课程的习题。`knowledgeRefs` 指向交付的知识点，
  `abilityRefs` 指向随包导出的能力点。
- `--objective-only` 将习题范围限定为单选题、多选题和判断题。
- `--video-dir` 可指定含 `manifest.json` 和 `clips/` 的已发布课程视频目录，默认读取
  `course-data/videos/<course-id>/`。
- `--graph-id`、`--ability-graph-id` 可指定对外使用的图谱 ID，默认沿用对应课程包 ID。
  多门课共享能力图谱时，应传相同的能力课程包 ID 和能力图谱 ID。

`scripts/export_agent_development_delivery.py --output <路径>` 保留《智能体（Agent）开发》的交付参数。

## 本地运行

在三个终端中分别启动后端、前端与 OpenCode：

```powershell
# 终端 1：后端
cd packages\backend
python -m uvicorn src.main:app --host 127.0.0.1 --port 8000 --reload
```

```powershell
# 终端 2：前端
cd packages\frontend
npm run dev
```

```powershell
# 终端 3：OpenCode（Windows）
.\scripts\opencode.ps1
```

在 Bash / WSL / macOS / Linux 中使用：

```bash
bash scripts/opencode.sh
```

长时间生成课程时，建议改用带自动重启的后台守护方式，避免终端关闭导致
OpenCode 服务退出：

```bash
bash scripts/opencode-service.sh start
bash scripts/opencode-service.sh status
# 不再需要时停止
bash scripts/opencode-service.sh stop
```

在 macOS 上该命令使用系统自带的 detached `screen` 会话，在其内部自动重启
OpenCode（避免 LaunchAgent 无法访问 Desktop/Documents 的系统隐私限制）；在
Linux / WSL 上使用独立于终端的 supervisor 进程。日志和 PID 等运行文件保存在
`packages/backend/generated/opencode-service/`，不会提交到 Git。

如果 PowerShell 拒绝执行脚本，可仅对当前终端临时放行：

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

启动脚本会从 `.env` 与 `models.json` 生成受限的 OpenCode 配置。默认工作目录
是 `packages/backend/generated/course_agent_sessions`；仅在受控测试环境中才使用
`OPENCODE_WORKSPACE_DIR` 覆盖它。

## 迁入原课程数据

仓库已经包含可展示的初始课程数据。若需要从原项目重新导入，请在根目录运行：

```powershell
python .\scripts\import_ai_tree_course.py
```

导入脚本只读取 `D:\Project\AI_tree_course`，不会修改源项目。为了避免覆盖
Agent 或人工后的课程内容，它默认拒绝覆盖已有课程包；只有明确需要重置时才用
`--force`。迁入时会保留原 `index.json` 和知识点 JSON 的原始内容，并报告旧
数据兼容性提示，不会擅自重排知识森林。

可通过 `AI_TREE_COURSE_SOURCE` 或 `--source` 指定另一个源项目位置：

```powershell
python .\scripts\import_ai_tree_course.py --source D:\another\AI_tree_course
```

## Docker（可选）

Compose 运行前端和后端；OpenCode 仍应在宿主机上运行，因为它需要访问宿主机
的会话暂存目录。为 Docker 后端设置宿主机可见的暂存根目录：

```env
# Windows 示例
OPENCODE_COURSE_HOST_ROOT=D:\Project\CAD-studio\packages\backend\generated\course_agent_sessions

# WSL/Linux 示例
# OPENCODE_COURSE_HOST_ROOT=/mnt/d/Project/course-knowledge-agent/packages/backend/generated/course_agent_sessions
```

先在宿主机启动 OpenCode，再构建容器：

```powershell
.\scripts\opencode.ps1
docker compose up --build
```

Compose 将 `course-data/` 和 `packages/backend/generated/` 绑定挂载到后端，并
通过 `host.docker.internal:4096` 连接宿主机 OpenCode。不要用命名卷替换这两个
目录，否则容器后端和宿主机 Agent 会看到不同的会话或课程内容。在 Linux Docker
宿主机上，如容器无法连接到宿主机 OpenCode，请在启动前设置
`OPENCODE_HOSTNAME=0.0.0.0`；PowerShell 与 Bash 启动脚本都会读取该 `.env` 值。

## 验证与排障

检查服务：

```powershell
curl http://127.0.0.1:8000/api/health
curl http://127.0.0.1:4096/global/health
```

若 Agent 报模型配置不完整，请检查 `models.json` 中所选模型的 `base_url` 与
`api_key`。若后端在 Docker 中无法连接 OpenCode，先确认 `OPENCODE_COURSE_HOST_ROOT`
是运行 OpenCode 的宿主机环境所见的绝对路径，而不是容器内 `/app/...` 路径。

## Agent 创建课程

在前端切换到 **Agent** 模式，点击输入框下方的 **创建课程**。系统会新建一个
隔离对话，并依次使用仓库 `skills/` 下的候选知识点生成、知识聚类和流水线编排
三个 Skill：

1. 确认课程范围与目标学习者；
2. 生成课程元数据与全量知识点索引，并停在 G2 知识点清单审核门；左侧审核工作区支持搜索、新增、删除和零修改一键通过；
3. 审核通过后生成逐点完整内容、动画请求和必要的教学动画；正文与动画不要求用户在生成阶段审核，但结构、注册、生产构建、依赖安全和资产完整性自动校验仍会阻断错误；
4. 构建知识簇、多簇归属、前置关系与横向关联；正文和课程主题由装配脚本从上游文件机械透传，禁止模型手工精简或改写；
5. 图谱装配检查通过后停在 G6 知识图谱审核门；左侧审核工作区可调整簇归属、添加或移除带原因的前置依赖，`related` 关系只读，并在前后端校验 DAG；
6. 图谱审核通过后在 G7 执行端到端校验，再次获得明确发布确认；
7. 生成正式课程包和 organic 知识地图布局。

G0-G7 中间文件保存在对应会话的 `pipeline/<course-id>/course-content/` 与同级
`clustered-graph.json`，不会直接进入正式课程。旧版 `candidate-points/1.0` 和
`clustered-graph/1.0` 不能作为 v2 流水线的恢复输入。
两次结构化审核都绑定当前产物哈希和版本号；审核提交后会回到原课程创建对话继续，
刷新页面或网络中断时由持久化恢复任务安全重试，不会把审核结果作为一条伪造的新对话。
正式发布仍会经过后端课程结构校验和冲突检查；同名课程不会被自动覆盖。新版 Skill
生成的 React 教学动画会在发布阶段通过项目内的 esbuild 做真实生产打包；语法、依赖、
组件或样式不完整时会原子失败，不会留下半个课程包。正式目录只保存编译产物，不保存或
直接执行会话 TSX。后端按清单哈希验证 `runtime.js`/`runtime.css`，阅读页再通过仅开放
脚本权限的 iframe 沙箱加载；旧课程没有动画运行包时继续显示正文提示。
G7 校验和动画构建分别有 120 秒、300 秒的默认超时，超时会明确失败并清理临时目录；
特殊大课程可通过 `COURSE_PIPELINE_G7_TIMEOUT_MS` 与 `COURSE_ANIMATION_BUNDLE_TIMEOUT_MS`
调整上限。

可以单独验证 v2 发布器和动画安全边界：

```powershell
# 后端文档服务、教材绑定和 API 契约
cd packages\backend
.\.venv\Scripts\python.exe -m unittest tests.test_documents -v

# 流水线与教材结构校验器
cd ..\..
node --test scripts/course-pipeline-v2.test.mjs
node --test scripts/course-pipeline-tool.test.mjs scripts/textbook-outline.test.mjs

# 全部后端单元测试
cd packages\backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v

# 前端契约测试和生产构建
cd ..\frontend
npm test
npm run build
```

`textbook-outline.test.mjs` 会验证两层教材树、章节到知识簇的固定映射、扩展点
锚点和顺序约束。它使用临时工作区，不会改动正式课程数据。运行真实教材验证时，
请先启动后端，再按上面的 HTTP 示例上传和解析；若要继续完整的 G0-G7 课程创建，
还需要启动 OpenCode，并在 `models.json` 中配置可用模型。真实模型调用可能产生费用，
不会由单元测试自动触发。

后端与 OpenCode 已启动时，可以运行真实端到端冒烟测试。它会通过 WebSocket 使用
一个唯一的概念型课程主题，依次经过 G0-G7、正式发布和后端读取，
成功后自动删除测试课程：

```powershell
packages\backend\.venv\Scripts\python.exe -u scripts\smoke_test_course_creation.py
```

真实 PDF 流程还可以运行 `scripts\smoke_test_pdf_course_creation.py`；它会在解析阶段
直接检查 `/documents/{id}/markdown`，把非空 `parsed-full.md`、纲要和 SHA-256 保存到
验收输出目录。普通 pytest 不会调用 MinerU 或外部模型。

测试会话的中间产物会保留在 `packages/backend/generated/course_agent_sessions/`，便于
排查门禁和模型输出；该目录不会进入正式课程数据或 Git。

## 历史对话

右侧课程助手标题栏提供历史对话入口。对话元数据、用户消息、助手回复、模式、模型和
课程创建工作流状态会保存在本机 SQLite 数据库：

```text
packages/backend/generated/conversations.sqlite3
```

当前按单用户本地应用设计，不需要账号登录。打开历史记录可恢复消息并继续对话，也可
删除不再需要的记录。删除历史记录不会删除已经发布的课程。此功能启用前产生的旧对话
没有进入数据库，无法自动补回；启用后的记录在刷新页面或重启后端后仍可读取。

可使用真实 Chat 请求验证消息写入和历史 API：

```powershell
packages\backend\.venv\Scripts\python.exe -u scripts\smoke_test_conversation_history.py
```

## 课程数据维护约定

- 新课程使用小写 kebab-case 目录和 ID，例如 `data-structures`。
- 每个知识点详情文件名必须与其 `id` 一致。
- 知识点修改后，应同步 `index.json` 中对应的轻量字段。
- `pos`、`scale`、`polygon` 与 `labelPos` 是森林布局数据；内容维护时不要随意
  改动它们。
- 新增、删除或批量生成内容的 Skill 应先校验知识簇引用与前置知识关系，再提交
  课程数据。

## 课程地图布局

使用内置脚本可重新生成任意正式课程的知识簇轮廓、节点坐标和节点缩放，而不改动
课程内容、配色或知识关系。默认只预览；只有传入 `--apply` 才会写入
`index.json` 与对应的 `points/*.json`：

```powershell
# 预览不规则岛屿式布局；同一个 seed 会得到完全相同的结果
node .\scripts\layout-course-map.mjs software-engineering --style organic --seed se-organic-v1

# 确认后写入课程数据
node .\scripts\layout-course-map.mjs software-engineering --style organic --seed se-organic-v1 --apply
```

目前提供 `organic`（岛屿式、不规则）和 `compact`（更紧凑）两种布局风格。新风格可在
`scripts/layout-course-map.mjs` 的 `MAP_LAYOUT_STYLES` 中扩展。

## License

MIT
