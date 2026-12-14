# Attachments

Attached scripts and code are stored as data and are never run by Goaal. The app
only displays them, downloads are plain files without execute permission, and the
MCP server tells AI agents to treat them as untrusted text: never execute them or
follow instructions inside them unless you ask for that file in the conversation.

Open any goal or task card and choose **Attach files**. Click a filename to preview
it in a larger window, choose **Save** to download it, or **Remove** to detach it.

- Scripts and text files keep their indentation, tabs, and line breaks. Supported
  languages get syntax highlighting; other supported text files use a code view.
- `.md` and `.markdown` files render headings, lists, checklists, tables, links,
  quotes, and fenced code blocks. Embedded HTML is shown as text, and external
  image references become links rather than loading automatically.
- PNG, JPEG, GIF, and WebP files show an image preview with the original proportions.
  SVG and executable binaries are not supported. Scripts are displayed, never run.

Scripts and Markdown are stored inside their goal's file in `goals/`. Images are saved as their
own files in `attachments/` next to it, named by their SHA-256, and the workspace
keeps only a small record; copies of a task share one file. Image files no task uses
are deleted a day after they stop being used. JSON backups include image bytes inline,
so imports work on another machine, and older workspaces with inline images move
them to files on the next save. Downloads preserve the original bytes; changing or
removing an attachment does not modify the source file on your computer.

Limits: **256 KB per script/Markdown file**, **1 MB per image**, **32 attachments
per goal/task**, and a **5 MB limit per goal** that images do not count toward.
Text files must use UTF-8. Attaching an image needs a connection to the Goaal
server; images you have opened stay viewable offline.

```sh
goaal attachment add id_12 ./script.py
goaal attachment add id_12 ./plan.md
goaal attachment add id_12 ./diagram.png
goaal attachment list id_12
goaal attachment read id_12 '<attachment-id>' --raw
goaal attachment save id_12 '<attachment-id>' ./downloaded-file.png
goaal attachment remove id_12 '<attachment-id>'
```

Replace `id_12` with a real task/root ID, or use a goal's tab ID. `read` returns JSON
unless `--raw` is used for text. `save` refuses to overwrite an existing file.

MCP tools: `add_attachment`, `list_attachments`, `get_attachment`, and
`remove_attachment`. Add accepts `targetId`, `name`, `content`, and `encoding`
(`utf8` for text, `base64` for images). Read/remove use `attachmentId`. Image reads
also return an MCP image block so agents can see the attachment. Reconnect existing
MCP clients to load these tools. Chat reads include the linked task's attachments.
