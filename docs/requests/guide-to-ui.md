# guide → ui: toast over the chat composer

From: guide (task page). For: ui (src/js/05-ui.js, src/css/10-base.css).

1. **Toasts sit on top of the chat composer.** On the task page the composer is at the bottom center and the
   toast stack is too: right after setup ("Pronto, Rebeca! O Task REC está configurado.") the toast covers
   the send arrow for a few seconds (seen in tests/guide screenshots; Playwright could not click "Enviar").
   Suggestion: place `.toasts` above the composer on `.layout-chat` pages (e.g. `bottom: 120px`), or at the
   top-right. The guide does not move it itself (not my file).

2. FYI: the global `.empty` class (empty states, `padding: 48px 20px`) is easy to hit by accident — the
   guide used `empty` as a modifier on thumbnails and the destination path and got 96 px-tall boxes. The guide
   now uses `gd-noshot` / `gd-none`; maybe note it in the class list at the top of 10-base.css.
