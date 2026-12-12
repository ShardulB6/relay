# Privacy policy

Relay is a browser extension that runs an AI agent in Chrome's side panel. Relay has no servers
and no accounts, and it collects no analytics or telemetry. Its developer never receives your
data.

## What leaves your browser

To answer you, Relay sends data to the model provider you connect, and to no one else. It sends it
from your browser, straight to that provider:

| Provider   | Where it goes                                                   |
| ---------- | --------------------------------------------------------------- |
| OpenAI     | `api.openai.com`, and `auth.openai.com` to sign in with ChatGPT |
| OpenRouter | `openrouter.ai`, which forwards it to the model you pick        |

What a request holds:

- The conversation: your messages and the agent's replies so far.
- The title and address of the tab you are on when you send a message, unless you blocked that
  site in Relay's settings.
- What the agent reads from your tabs to do the task: a text view of a page, screenshots,
  whatever JavaScript the agent runs in a page returns, and your other open tabs: their titles and
  addresses on sites Relay may read, and only their sites otherwise. The text view includes what is
  typed into the page's fields, except the passwords, card details and one-time codes Relay
  recognizes as such. Screenshots show whatever is on screen, and the agent's JavaScript can read
  anything in the page, those included. Relay asks you before it reads a site you didn't name in
  your message or weren't on, unless you set that site to Allow in Relay's settings.
- Files you attach: images, and the text of PDFs.
- For conversation titles, your first message also goes to the title model you choose in
  settings.

Each provider handles this data under its own terms and privacy policy. Read them before you
connect one.

Websites also receive what the agent types, submits or uploads on them for you, as they would if
you did it yourself.

## What stays in your browser

Relay keeps these in the extension's own storage, on your device:

- Your conversations, in a database in the extension's private file system.
- Files you attach, until you clear your history.
- Your settings, site rules and saved userscripts.
- Your API keys and ChatGPT sign-in tokens, unencrypted, in the extension's storage. Other
  extensions and websites cannot read it, but anyone with access to your browser profile can.

**Clear all history** in settings deletes every conversation and attached file. Disconnecting a
provider deletes its key or tokens. Uninstalling Relay deletes everything it stored.

## What Relay does not do

- It does not sell your data, or share it with anyone but the provider you connect.
- It does not use your data for advertising, or for anything but doing what you ask.
- It does not send data to its developer.

## Permissions

| Permission                                           | Why Relay needs it                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `sidePanel`                                          | Relay runs in the side panel.                                                                                          |
| `debugger`                                           | To read and control the tabs you ask it to, through the Chrome DevTools Protocol. Chrome shows a banner while it does. |
| `tabs`                                               | To list, open, switch and close tabs for the agent, and to read the title and address of the tab you are on.           |
| `storage`, `unlimitedStorage`                        | To keep your settings, conversations and attached files on your device.                                                |
| `userScripts`                                        | To run the userscripts you approve on the sites you choose.                                                            |
| `api.openai.com`, `auth.openai.com`, `openrouter.ai` | To call the model providers you connect.                                                                               |
| Optional access to sites                             | Asked for in settings, for the sites a userscript runs on, when you give it access to them.                            |

## Contact

Questions about this policy: open an issue at <https://github.com/ShardulB6/relay/issues>.
