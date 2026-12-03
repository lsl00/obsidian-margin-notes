# PDF Margin Notes

在 Obsidian 内置 PDF 阅读器里高亮文字，或在图片、表格和空白处画矩形。高亮颜色、矩形边框颜色和实线或虚线都可调整，笔记可以留空。笔记既能显示在页面旁边，也能在右侧「PDF 笔记」面板里集中查看。

## 安装与构建

1. 解压 `dist/pdf-margin-notes.zip`，把里面的 `pdf-margin-notes` 文件夹放到目标 vault 的 `.obsidian/plugins/`。
2. 重载 Obsidian，在「设置 → 第三方插件」中启用 **PDF Margin Notes**。

源码在 `src/`。在此项目目录执行 `npm ci` 和 `npm run build`，可安装文件会生成在 `dist/pdf-margin-notes/`。

## 使用

- 选中文字后点 PDF 工具栏的高亮图标。画矩形时，先点虚线方框图标，再在一页内拖动。按 Esc 退出框选。
- 点击 PDF 工具栏的侧栏图标，打开「PDF 笔记」。点击标注类型或摘录定位到原文，点击铅笔编辑或删除。
- 页面留有足够空间时，笔记会显示为页边卡片。点击卡片可编辑，也可以从右侧面板切换卡片显示。
- 右侧面板的下载按钮会导出带原生高亮和矩形批注的 `*.annotated.pdf`。平时添加和编辑批注只写 Markdown，源 PDF 保持只读。

## 默认目录和双链

批注保存在 **vault 根目录的 `PDF Annotations/`**。目录是扁平的。一份 PDF 第一次保存批注时创建一个 Markdown 文件，此后该 PDF 的高亮、矩形和笔记都写进同一文件。文件名带书名和根据 PDF 原始路径生成的短后缀，便于区分不同目录下的同名 PDF。

例如，`Books/Systems/Systems.Performance.2ed.pdf` 的批注文件是 `PDF Annotations/Systems.Performance.2ed--4d9356e8d6877066.annotations.md`。

每条批注都有固定的 Obsidian 块 ID。点侧栏该条批注旁的链条图标可复制链接，把它贴进其他 Markdown 笔记即可建立双链。例如 `[[PDF Annotations/某本书--路径后缀.annotations#^anno-实际ID|这里的调度器批注]]`。链接打开的是 Markdown 里的批注块，块标题可跳到 PDF 对应页。PDF 上的精确定位入口在侧栏。

批注正文是普通 Markdown，可以直接编辑。每条批注的页码、坐标、颜色和线型由插件写入相邻的 HTML 注释。通过 Obsidian 移动或重命名 PDF 时，启用「自动更新内部链接」，或在提示里同意更新。Obsidian 会更新来源和页码链接，批注文件名和块 ID 都保持稳定。删除最后一条批注后仍保留该文件。

## Remotely Save 与 WebDAV

各设备在相同的 vault 相对路径放置同版本 PDF，并启用本插件。Remotely Save 会按普通文件规则同步 `PDF Annotations/`，请确认你的路径过滤规则包含该目录。同步后，在阅读中的 PDF 会自动刷新标注。

同一 PDF 的批注现在共用一个文件。两台设备离线时各自修改同一 PDF 的批注，会触发 Remotely Save 对同一 Markdown 文件的冲突处理。不同 PDF 的批注写在各自的文件中。

桌面版 Obsidian 1.15.1 和 Remotely Save 0.5.25 用于验证。移动端实机兼容性尚未验证。
