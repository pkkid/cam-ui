# Sign in

Mockup: [05-sign-in](../../mockups/05-sign-in.html). The mockup's four
panels are now the content of the **Sign in…** dialog in Settings, Camera
accounts ([settings.md](settings.md)); there is no sign-in page in front of
the shell. With no camera account the app still opens to the shell, and
the wall's empty state links to Camera accounts (`#/settings/account`).

Sign-in lives in Settings so more camera providers can sit side by side:
each registered brand has its own row and its own dialog. The dialog is
built from the brand's `SetupSpec` (`account.get` returns it as `setup`,
with `masked` for a `secret` field). A setup whose fields include a key id
and an API key (`keyId`, `apiKey`), as Wyze's does, gets the steps below;
any other brand gets one form with all its fields, each field's label and
hint, then the code and Cameras found steps.

Wyze needs four things for a third-party client: email, password, and an API
key (Key ID plus API Key) the user makes once in Wyze's developer console.
Sign-in asks for them in two steps so the API key gets its own explanation.

## Steps

1. **Wyze account** (nothing is sent yet): "Sign in to Wyze", email and
   password (masked, with show), **Continue**.
2. **API key**: "Add your Wyze API key". Why ("Wyze requires a personal API
   key for apps other than its own. It takes a minute and is free."), a text
   link **Get a key from Wyze** (opens `developer-api-console.wyze.com` in
   the browser, with the external link icon), Key ID (mono) and API Key
   (masked, with show), **Sign in**, which runs `auth.login.start`. Back
   returns to step 1 with what was typed.
3. **Verification code** (only when the brand answers
   `needs_verification`): six digit boxes as in Mesh UI (advance as you
   type, Backspace steps back, a paste fills them, the sixth digit
   submits), "Enter the 6-digit code from your authenticator app" (or "sent
   to your phone", "sent to your email", or the hint the brand gives, from
   `offered`), **Verify** (`auth.login.verify`). In demo mode the dialog says
   which code to type.
4. **Cameras found** (`camera.import`, or `camera.list` while a brand has
   no import): every camera with its model and a status ("Ready, local",
   "Ready, through Wyze", "Not supported"), then **Open the wall**, which
   closes the dialog and opens the wall. Unsupported cameras are listed so
   nothing silently disappears.

The footer band holds Cancel (Close on step 4) and the step's button, as
every Cam UI dialog. Closing the dialog forgets everything typed.

## Errors

- Wrong email or password: back on step 1, under the fields, the brand's
  reason in plain words.
- Key ID or API Key rejected: on step 2, "Wyze did not accept this API key.
  Check it in the developer console, or make a new one."
- Wrong code: the boxes turn red, "That code didn't work. Try the newest
  one." A sign-in that stopped waiting: "This sign-in timed out. Go back and
  sign in again."
- Rate limited: "Wyze is limiting sign-in attempts. Try again in 4:59."
  counting down from `retryAfterSec`, the button disabled until it ends.
- No connection: "Could not reach Wyze. Check your connection and try
  again."

A failed sign-in is never retried on its own.

## Storage

The password is used once and never stored. The access and refresh tokens,
the API key and every camera's connection keys go to the `SecretStore`
(see [../../architecture/security.md](../../architecture/security.md)).
Without a real keychain the session lasts until the app quits: Cameras
found and the Camera accounts footnote say "No keychain found. You will
sign in again next time Cam UI starts."
