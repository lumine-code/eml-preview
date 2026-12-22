# eml-preview

Read email messages and open or save their attachments.

## Features

- **Preview**: uses the full pane width and keeps the subject, addresses, date and attachments visible as you scroll.
- **Email links**: click a sender or recipient to compose a message, or right-click and choose Copy Email Address to copy the address without the display name.
- **Web links**: open links in a browser or copy their destination and displayed text separately.
- **Message formats**: switches between the original HTML and plain text alternatives and shows quoted replies expanded by default.
- **Privacy**: displays embedded raster images and blocks remote images until you request them. Sender styles, forms and scripts stay disabled.
- **Attachments**: uses the editor’s file icons, opens supported files in the workspace and saves individual files or all attachments.
- **Images**: copies pictures to the clipboard or opens them in a temporary Image Editor tab when available.
- **Source**: shows the original headers and follows edits in a separate text editor.
- **Printing**: prints the displayed message without the surrounding editor controls.
- **Navigation**: jumps to headers, attachments, the message body and nested replies from Navigation Panel.

![Open an attachment from the message bar or load blocked images on demand.](.github/demo.png)

## Installation

To install `eml-preview` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/eml-preview`.

## Reading messages

Open an `.eml` file to read it. Right-click the message bar to switch between HTML and plain text, show the full headers, open the source or save all attachments. Both the bar and the body offer printing. Select All applies to the clicked area. Copy appears when that area contains a selection. Install `language-eml` separately for syntax highlighting and folding. HTML uses the editor theme. External web and email links require confirmation.

Click the vertical line beside a quoted reply to collapse it. Click Quoted message to expand it again.

Right-click a web link and choose Copy Link Address to copy the full URL without opening it. Copy Link Text appears when the label differs from the URL. The preview also recognizes HTTP and HTTPS addresses in plain text and quoted replies.

Click an attachment to open a PDF, attached message, plain text, CSV, JSON or common raster image in a temporary workspace file. Other file types prompt for a save location. Right-click a file for Open, Save As or Save All Attachments. Save dialogs start in the folder containing the message. Saving all adds a numeric suffix to duplicate names. The preview accepts messages up to 96 MiB, up to 500 attachments and up to four million characters of decoded body text.

Choose Load images beside the blocked image count to fetch remote PNG, JPEG, GIF and WebP images for this message. Requests can reveal that you opened the message. Images are kept in memory until the message reloads or closes. The preview limits downloads to 4 MiB per image and 12 MiB per message.

Right-click a displayed image to copy it at its original size or save the original file. Copy Image places a still PNG on the clipboard. Open in Image Editor appears when the image editor service is available and opens a temporary tab without writing a file. These actions reuse the loaded image.

## Commands

Commands available in `lumine-text-editor:not([mini])`:

- `eml-preview:toggle`: show or close the preview beside an EML source file.

Commands available in `.eml-preview`:

- `eml-preview:toggle`: close the preview,
- `eml-preview:open-source`: open the message in a text editor,
- `eml-preview:toggle-plain-text`: switch between HTML and plain text,
- `eml-preview:toggle-headers`: show or hide all original headers,
- `eml-preview:save-all-attachments`: choose a destination folder for all attachments,
- `eml-preview:print`: print the displayed message.

Commands available in `.eml-preview a[data-email-address]`:

- `eml-preview:copy-email-address`: copy the clicked email address without its display name or link parameters.

Commands available in `.eml-preview .eml-body a[data-link-address]`:

- `eml-preview:open-link-in-browser`: confirm and open the destination in the default browser,
- `eml-preview:copy-link-address`: copy the destination URL,
- `eml-preview:copy-link-text`: copy the displayed link text.

Commands available in `.eml-preview .eml-head .eml-subject`:

- `eml-preview:copy-subject`: copy the message subject.

Commands available in `.eml-preview .eml-file`:

- `eml-preview:open-attachment`: open the selected attachment in the workspace,
- `eml-preview:copy-file-name`: copy the attachment name,
- `eml-preview:save-attachment-as`: save the selected attachment to a chosen location.

Commands available in `.eml-preview .eml-body img`:

- `eml-preview:open-in-image-editor`: edit the clicked image in a temporary tab,
- `eml-preview:copy-image`: copy the clicked image to the clipboard,
- `eml-preview:copy-image-address`: copy the original URL of a downloaded image,
- `eml-preview:save-image-as`: save the clicked image to a chosen location.

## Customization

Adjust body spacing in your `styles.css`.

```css
.eml-preview .eml-body {
  line-height: 1.8;
  color: var(--text-color-highlight);
}
```

## Services

- `background-tips.provider`: provided to background tips to suggest opening saved messages.
- [`eml.message`](docs/eml.message.md): provided to email tools for access to the current source.
- `navigation.adapter`: provided to Navigation Panel to reveal sections in the rendered message.
- [`image-editor`](https://github.com/lumine-code/image-editor/blob/master/docs/image-editor.md): consumed to open images from memory in temporary tabs.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
