# dosya for Obsidian

Sync your vault between desktop and phone, share a note as a link, and keep big attachments off your devices, with dosya.

![Syncing a vault and sharing a note](docs/screenshots/sync.gif)

## Why dosya

- **A free plan.** Sync works on dosya's free plan, so you can start without paying.
- **The same files on desktop and phone.** Edit on one device, find the change on the other.
- **Share a note as a link.** Send one note, or a whole folder, to anyone. Add a password or an expiry if you like.
- **Keep big attachments off your phone.** Videos and large images live on dosya and open when you need them, so they don't fill every device.

## Set up in 4 steps

1. [Create a dosya account](https://app.dosya.dev/sign-up?utm_source=obsidian-plugin) if you don't have one. The free plan is enough to start.
2. [Create a key for Obsidian](https://app.dosya.dev/integrations/obsidian?utm_source=obsidian-plugin) on dosya. That page makes a key with the permissions the plugin needs.
3. In Obsidian, open **Settings**, then **Community plugins**. Turn on community plugins if asked, choose **Browse** and search for **dosya**. Install it, turn it on and paste the key under **dosya**.
4. Choose a workspace and a folder for this vault, then run **Sync now**.

Repeat on your other devices with the same key and folder.

### Install by hand

If you can't find dosya under **Browse**, install it from the [latest release](https://github.com/dosya-dev/obsidian-dosya/releases/latest). Download `main.js`, `manifest.json` and `styles.css`, and put them in a new folder named `dosya` inside your vault's `.obsidian/plugins` folder. Then restart Obsidian and turn on **dosya** under **Settings**, then **Community plugins**. The `.obsidian` folder is hidden on most computers, and on a phone you need a file manager that shows hidden folders.

## Features

- **Two-way sync** between all your devices: new, edited, renamed and deleted notes and files, with auto-sync on start, on a schedule and shortly after you stop typing.
- **Conflicts keep both versions.** If two devices edit the same note, we save a conflict copy next to it, and a conflicts view lists them.
- **Deletes go to the trash.** You can restore them from the trash on dosya for 7 days on Free and 30 days on paid plans, and we ask first when a sync would delete a lot of files.
- **Share as dosya link** from the command palette or the file menu, for a note or a folder. A shared links view lets you copy or revoke links.
- **Store big attachments on dosya.** Set a size limit, then files you drop or paste above it are uploaded and the note gets a link. Bring one back whenever you want it in the vault again.
- **Works on mobile.** Desktop and phone use the same plugin.
- **Settings sync is optional.** Themes, plugins and hotkeys sync only if you turn it on. Your workspace layout never syncs.
- **Excluded files.** List the patterns you don't want synced.
- **A sync log** shows what was uploaded, downloaded, skipped or renamed.

On a computer, the plugin checks the sync folders you set up in the dosya desktop app, and stops if one of them holds your vault or sits inside it. It does not check the dosya.dev location in Finder or the dosya drive in File Explorer, so don't keep a vault in either while the plugin syncs it. It cannot see the Mac App Store version's settings, and may not see the Microsoft Store version's, so keep those and the plugin on different folders.

![Sharing a note](docs/screenshots/share.png)

## Free and paid

| | Free | Paid plans |
| --- | --- | --- |
| Sync across devices | Yes | Yes |
| Share notes and folders as links | Yes, within the plan's share-link limits | No cap on active links or expiry |
| Store big attachments on dosya | Yes, with private links | Yes |

The share dialog shows your plan's real limits and disables the options it doesn't allow. Your storage use shows on the plugin's settings page. Plans and limits are on [dosya.dev](https://dosya.dev/integration/obsidian/?utm_source=obsidian-plugin).

![The plugin settings](docs/screenshots/settings.png)

## Needs an account, and what we send

Needs a dosya account (free plan available). Notes and files you sync, share or offload are sent to dosya's servers. Some features need a paid plan.

## Privacy

The plugin has no telemetry and no analytics, and it shows no ads. It talks only to dosya's servers: the dosya API (`api.dosya.dev`), and the short-lived dosya file storage links the API hands out for downloads and offloaded media. It does so only when you sync, share or offload, open its settings, or open a note that shows offloaded media. On a computer, the plugin reads the dosya desktop app's sync settings file, if it finds one, to avoid syncing the same folder twice. It never changes that file. Your API key stays in this vault's plugin data on your device.

Read the code in this repository. It is released under the MIT licence.

## Support

- [dosya for Obsidian](https://dosya.dev/integration/obsidian/?utm_source=obsidian-plugin)
- [Help center](https://help.dosya.dev/?utm_source=obsidian-plugin)
- [Report a problem](https://github.com/dosya-dev/obsidian-dosya/issues)

dosya is an independent service. This plugin is made for Obsidian users and is not affiliated with Obsidian.
