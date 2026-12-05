# Sign in

Mockup: [05-sign-in](../../mockups/05-sign-in.html). Shown instead of the
shell when there is no session, in a narrow window like Mesh UI's sign in.

Wyze needs four things for a third-party client: email, password, and an API
key (Key ID plus API Key) the user makes once in Wyze's developer console.
Sign-in asks for them in two steps so the API key gets its own explanation.

## Steps

1. **Wyze account** (`auth.login.start` runs after step 2): "Sign in to
   Wyze", email and password, **Continue**. Footer: "Just looking? Try demo
   mode".
2. **API key**: "Add your Wyze API key". Two lines on why ("Wyze requires
   a personal API key for apps other than its own. It takes a minute and is
   free."), a text link **Get a key from Wyze** (opens
   `developer-api-console.wyze.com` in the browser, with the external link
   icon), Key ID and API Key fields (API Key masked, with show), **Sign
   in**.
3. **Verification code** (only when Wyze asks, `needs_verification`): six
   digit boxes as in Mesh UI, "Enter the code from your authenticator app"
   (or "sent to your phone", from what Wyze reports), **Verify**.
4. **Cameras found** (`camera.import`): a list of every camera with model
   and a status per row ("Ready, local", "Ready, through Wyze", "Not
   supported"), then **Open the wall**. Unsupported cameras are listed so
   nothing silently disappears.

## Errors

- Wrong email or password: under the fields, Wyze's reason in plain words.
- Key ID or API Key rejected: on step 2, "Wyze did not accept this API key.
  Check it in the developer console, or make a new one."
- Rate limited: "Wyze is limiting sign-in attempts. Try again in 5m."
  (`retryAfterSec`), the button disabled with a countdown.

## Storage

The password is used once and never stored. The access and refresh tokens,
the API key and every camera's connection keys go to the `SecretStore`
(see [../../architecture/security.md](../../architecture/security.md)). Without
a real keychain the session lasts until the app quits, and the sign-in
screen says so.
