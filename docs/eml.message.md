# eml.message

Reads the source of a displayed message, including unsaved edits.

| Version | Provided by    | Consumed by    | Owner       |
| ------- | -------------- | -------------- | ----------- |
| 1.0.0   | provideMessage | consumeMessage | eml-preview |

## Registration

Declare `"eml.message": {"versions":{"^1.0.0":"consumeMessage"}}` in `consumedServices`. Commands on `[data-eml-message]` can contribute to the header context menu at `[data-eml-header]`.

## Contract

```ts
type MessageService = {
  itemForTarget(target: Element): object | null;
  getSource(
    item: object,
    options?: { signal?: AbortSignal },
  ): Promise<{
    filePath: string;
    source: string | Buffer;
    editor: TextEditor | null;
    isCurrent(): boolean;
  } | null> | null;
  openSource(item: object): Promise<TextEditor> | undefined;
};
```

## Minimal example

```js
const item = service.itemForTarget(event.target);
const snapshot = item && (await service.getSource(item, { signal }));
if (snapshot?.isCurrent()) inspect(snapshot.source);
```

## Behavior

The synchronous lookup performs no I/O. Reading returns unsaved editor text when modified or the original file bytes otherwise. Stale results are discarded. Treat snapshots as read-only, check freshness before using a location and never persist the content in session state.

## Teardown

Dispose registrations and abort pending work when the service disappears. The workspace owns opened editors.

## Versioning

The provider offers 1.0.0 and consumers request ^1.0.0.
