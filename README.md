# eml-preview

Read email messages and open or save their attachments.

## Features

- **Preview**: uses the full pane width and keeps the subject, addresses, date and attachments visible as you scroll.
- **Email links**: opens your mail application when you select a sender or recipient and confirm the address.
- **Message formats**: switches between the original HTML and plain text alternatives and folds quoted replies.
- **Privacy**: displays embedded raster images and blocks remote images, sender styles, forms and scripts.
- **Attachments**: uses the editor’s file icons, opens supported files in the workspace and saves individual files or all attachments.
- **Source**: shows the original headers and follows edits in a separate text editor.
- **Printing**: prints the displayed message without the surrounding editor controls.

![The message bar keeps recipients and attachments above the scrollable email.](.github/demo.png)

## Installation

To install `eml-preview` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/eml-preview`.

## Reading messages

Open an `.eml` file to read it. Choose Text Editor in the launcher to inspect the original file. Install `language-eml` separately for syntax highlighting and folding. HTML uses the editor theme. External web and email links require confirmation.

Open a PDF, attached message, plain text, CSV, JSON or common raster image in a temporary workspace file. Use Save As to keep a permanent copy. Save All adds a numeric suffix to duplicate names. The preview accepts messages up to 96 MiB, up to 500 attachments and up to four million characters of decoded body text.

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

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
