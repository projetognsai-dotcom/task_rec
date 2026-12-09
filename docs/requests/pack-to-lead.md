# Request: pack → lead

The packaging skill (`skill/empacotar-task-rec`) makes no change to the app except the preset. It relies
on the three things below. Please keep them as they are, or tell me when they change.

## 1. The preset tag in `src/00-head.html`

`empacotar.py` finds exactly one `<script … id="taskrec-preset">…</script>`, in any attribute order. It
replaces only the content with
`{"clientName","logoDataUrl","accent","version","packagedAt"}`:
- the JSON is written with `<`, `>` and `&` escaped as `<`, `>` and `&`;
- `logoDataUrl` is `""` or `data:image/(png|jpeg|svg+xml);base64,…`;
- `accent` is `""` or a lowercase `#rrggbb`.

If the tag is missing or appears twice, packaging stops with an error. The rest of `task-rec.html` stays
byte for byte the same; the test checks this.

## 2. Final capability declaration

The install prompt (`skill/empacotar-task-rec/assets/prompt-instalacao.txt`) tells the client's Claude to
publish `task-rec.html` and then declare exactly:

```
{"desktop": {}, "db": {}, "user": {"scopes": ["profile"]}, "sample": {"images": true},
 "assets": {"upload": "interact"}, "dictation": {}, "downloads": true}
```

This already covers `data-to-lead.md` §1 (`assets: {upload: "interact"}`). If the app ever needs another
capability (for example `tts` or `mcp`), it has to be added to that template too. Otherwise clients
install the app without it.

## 3. Version

The packager reads `TR.version = '…'` from `00-core.js` as the default `--versao`. It shows that value in
the guide and writes it into the preset.

## Note: updating a client that already has the app

The prompt asks the client's Claude to look for an artifact called "Task REC" first. If one exists, it
republishes there (same link, same data) and does not create a new one. This keeps the db data that
belongs to that artifact.
