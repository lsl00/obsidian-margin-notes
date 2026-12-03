# PDF Margin Notes

在 Obsidian 内置 PDF 阅读器里高亮文字，或在图片、表格和空白处画矩形。文字支持高亮、下划线和删除线，矩形边框支持实线和虚线，颜色都可调整，笔记可以留空。笔记既能显示在页面旁边，也能在右侧「PDF 笔记」面板里集中查看。

## 安装与构建

1. 解压 `dist/pdf-margin-notes.zip`，把里面的 `pdf-margin-notes` 文件夹放到目标 vault 的 `.obsidian/plugins/`。
2. 重载 Obsidian，在「设置 → 第三方插件」中启用 **PDF Margin Notes**。

源码在 `src/`。在此项目目录执行 `npm ci` 和 `npm run build`，可安装文件会生成在 `dist/pdf-margin-notes/`。

## 使用

- 选中文字后会在光标下方出现横向菜单。先选高亮、下划线或删除线，再点色块直接保存。点铅笔可添加笔记、改样式或选自定义颜色。画矩形时，先点 PDF 工具栏的虚线方框图标，再在一页内拖动。按 Esc 退出框选。
- 点击 PDF 工具栏的侧栏图标，打开「PDF 笔记」。可以按页码、笔记正文或摘录搜索。点击标注类型或摘录定位到原文，直接点击 PDF 上的文字标注也可编辑。
- 页边笔记按标注位置和可用空间分配在 PDF 左右两侧，细线连到对应的标注。长笔记可点省略号展开；悬停在卡片或带笔记的标注上可预览正文，点击卡片可编辑。也可以从「PDF 笔记」面板切换卡片显示。侧栏和页边卡片使用 Obsidian 的 Markdown 渲染，支持 `$…$` 行内公式和 `$$…$$` 独立公式。
- 右侧面板的下载按钮会导出带原生高亮、下划线、删除线和矩形批注的 `*.annotated.pdf`。平时添加和编辑批注只写 Markdown，源 PDF 保持只读。

## 引用与反向高亮

选区悬浮栏有三个独立的复制按钮，对应 Quote、Callout 和 Quote in Callout。也可以从侧栏的批注菜单复制。将它们粘贴到普通 Markdown 笔记后，PDF 会自动高亮被引用的文字。点击高亮可跳到引用处。在桌面端从笔记点击引用里的 PDF 页码链接时，PDF 会在独立分栏打开；已有的 PDF 分栏会复用。如果同一位置还有自己的标注或被多条笔记引用，点击后可以选择编辑标注或打开指定来源。

已有的 PDF++ Markdown 引用会自动显示反向高亮，支持 `#page=…&selection=…` 和 `rect` 坐标链接，也支持指向插件批注块的双链。撤掉笔记里的链接后，对应的引用高亮随之消失。

PDF++ 直接写入 PDF 的批注由 Obsidian 的 PDF 阅读器显示。`#annotation=…` 链接和 PDF 内嵌批注没有自动导入到本插件的批注列表。导出的 PDF 包含你在本插件保存的标注。

## 批注目录和双链

批注默认保存在 **vault 根目录的 `PDF Annotations/`**。在「设置 → PDF Margin Notes → 批注目录」可填写 vault 内的相对路径，例如 `Reading/PDF Notes`。填写 `/` 可使用 vault 根目录。

点击「应用并迁移」后，插件会移动目前管理的批注 Markdown，保留文件名和每条批注的块 ID。允许 Obsidian 更新内部链接，可让其他笔记中的双链跟随移动。若目标已有同名文件或同一 PDF 的批注，迁移会暂停，让你选择其他目标或先处理冲突。

批注目录里的文件采用扁平结构。一份 PDF 第一次保存批注时创建一个 Markdown 文件，此后该 PDF 的高亮、矩形和笔记都写进同一文件。文件名带书名和根据 PDF 原始路径生成的短后缀，便于区分不同目录下的同名 PDF。

例如，`Books/Systems/Systems.Performance.2ed.pdf` 的批注文件是 `PDF Annotations/Systems.Performance.2ed--4d9356e8d6877066.annotations.md`。

每条批注都有固定的 Obsidian 块 ID。点侧栏该条批注旁的链条图标可复制链接，把它贴进其他 Markdown 笔记即可建立双链。例如 `[[PDF Annotations/某本书--路径后缀.annotations#^anno-实际ID|这里的调度器批注]]`。链接打开的是 Markdown 里的批注块，块标题可跳到 PDF 对应页。PDF 上的精确定位入口在侧栏。

批注正文是普通 Markdown，可以直接编辑。每条批注的页码、坐标、颜色和线型由插件写入相邻的 HTML 注释。通过 Obsidian 移动或重命名 PDF 时，启用「自动更新内部链接」，或在提示里同意更新。Obsidian 会更新来源和页码链接，批注文件名和块 ID 都保持稳定。删除最后一条批注后仍保留该文件。

## Remotely Save 与 WebDAV

各设备在相同的 vault 相对路径放置同版本 PDF，并启用本插件。Remotely Save 会按普通文件规则同步批注目录，请确认你的路径过滤规则包含该目录。迁移目录时，在一台设备上应用并完成 WebDAV 同步，再在其他设备同步并应用相同的目录设置。同步后，在阅读中的 PDF 会自动刷新标注。

同一 PDF 的批注现在共用一个文件。两台设备离线时各自修改同一 PDF 的批注，会触发 Remotely Save 对同一 Markdown 文件的冲突处理。不同 PDF 的批注写在各自的文件中。

桌面版 Obsidian 1.15.1 和 Remotely Save 0.5.25 用于验证。移动端实机兼容性尚未验证。
