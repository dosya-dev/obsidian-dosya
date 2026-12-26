# Manual device pass

Nothing here has been run yet. Tick a box only after you have seen the expected result on a real device, and note the build (`manifest.json` version, commit) and devices at the top of the PR.

**What you need**

- One desktop with Obsidian (call it Desktop) and one phone with Obsidian (Phone).
- A dosya test account whose API key is used for nothing else. Run one pass against the Free plan and, for the share-limit items, one against a paid plan.
- A build: `cd apps/obsidian && npm ci && npm run build`. Copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/dosya/` on both devices, then enable the plugin.
- Point both devices at the production API (the default base URL), the same API key (no folder limit) and the same vault folder.
- A 200-note vault, a 20 MB video, a PNG larger than the size limit, and a note with an embedded image.

Capture the README screenshots here: `docs/screenshots/sync.gif`, `share.png`, `settings.png`.

## 1. Setup

- [ ] **Setup and key check.** Setup: fresh vault, plugin enabled, no key. Action: paste the key, choose a workspace and a folder. Expected: the account card shows email, plan and storage; the status bar leaves "Not set up". A key limited to one folder is refused with a message to create one without a folder limit.

## 2. Sync

- [ ] **First sync of 200 notes.** Setup: Desktop holds the 200-note vault, Phone has an empty vault, same folder. Action: Sync now on Desktop, then on Phone. Expected: all 200 notes appear on Phone, the status bar shows progress and ends "Synced", a second sync uploads and downloads nothing, and there are no errors in the sync log.
- [ ] **Edit on Phone appears on Desktop.** Setup: both synced. Action: edit a note on Phone, wait for auto-sync (or Sync now), then sync Desktop. Expected: the edit shows on Desktop; no conflict copy.
- [ ] **Forced conflict.** Setup: both synced, turn off the network on Phone. Action: edit the same line of one note on both devices, reconnect Phone, sync Phone then Desktop. Expected: both versions exist on both devices, one as `<name> (conflict <device> YYYY-MM-DD HH-mm).md`, and the conflicts view lists it.
- [ ] **Rename.** Action: rename a note on Desktop, sync both. Expected: one file with the new name on both, no copy under the old name. Repeat with a case-only rename (`Note.md` to `note.md`): still one file.
- [ ] **Delete prompt at 21 deletes.** Setup: a synced vault of at least 300 notes. Action: delete 21 notes on Desktop and sync. Expected: a prompt "Move files to the trash?" naming 21 files; "Skip deletes" keeps them, "Continue" moves them to the trash on dosya (recoverable in dosya, never purged). Deleting exactly 20 of 300 notes (under both thresholds) does not prompt.
- [ ] **Plugin reload mid-sync.** Action: start a sync of many changes, then disable and re-enable the plugin (or force-quit the app on Phone) halfway. Expected: the next sync finishes with no duplicates and no missing changes, and nothing is re-uploaded whose bytes already match.
- [ ] **NFD file name.** Setup: a note named `Çalışma.md` created on macOS or iOS (decomposed name), and the same on Android or Linux. Action: sync both ways. Expected: one file `Çalışma.md` on every device, never two.

## 3. Desktop app overlap

- [ ] **Refusal, vault inside a synced folder.** Setup: the dosya desktop app syncs a folder that contains the vault. Action: Sync now. Expected: the plugin refuses with the overlap notice and syncs nothing.
- [ ] **Refusal, synced folder inside the vault.** Setup: the desktop app syncs a folder inside the vault. Action: Sync now. Expected: the plugin refuses with the "folder inside this vault" notice.

## 4. Sharing

- [ ] **Share a note.** Action: run "Share note as dosya link" on a note with an embedded image. Expected: link copied; open it in a private window and write down how dosya's share page renders the `.md` note and its embedded images (spec 5.3 asks for this result).
- [ ] **Share a folder, copy link, revoke.** Action: share a folder, run "Copy dosya link", then Revoke in the shared links view. Expected: the link works, copy returns the same link, a revoked link stops working.
- [ ] **Free vs paid limits.** Setup: Free account, then a paid account. Action: open the share dialog. Expected: on Free, the expiry options the plan does not allow are disabled and labelled "Free plan: links last up to N days"; creating more links than the plan allows shows a clear error naming the limit. On paid, the higher limits apply and no Free label shows.

## 5. Offloaded attachments

- [ ] **Offload a 20 MB video and bring it back.** Setup: offloading on, size limit 5 MB. Action: drop the video into a note. Expected: the file is on dosya under `_attachments-offloaded`, the note holds a link, the vault has no 20 MB copy. Then run "Bring back attachment" on the link: the file returns to the vault and the link is a normal embed.
- [ ] **Private offloaded image renders.** Setup: a note embedding an offloaded PNG. Action: open it in Reading view. Expected: the image shows (the presigned download returns an image content type); it still shows after the app restarts.
- [ ] **Live Preview shows offloaded media.** Action: open the same note in Live Preview. Expected: the image and the video render inline, not as a bare link.
- [ ] **Offloaded files do not sync down.** Action: sync Phone. Expected: `_attachments-offloaded` is not downloaded to Phone.

## 5b. Phone

- [ ] **Share a note on Phone.** Setup: a note on Phone that has not synced yet. Action: run "Share note as dosya link". Expected: a link is made and copied, the next sync links the note (no second upload, no conflict copy), and the link opens the note.
- [ ] **Offload a 20 MB video on Phone, then bring it back.** Setup: offloading on, size limit 5 MB. Action: add the video to a note on Phone, then run "Bring back attachment" on its link. Expected: the video goes to `_attachments-offloaded` on dosya and plays from the link; bringing it back puts it in the vault again with a normal embed; the app does not slow down or close.
- [ ] **300 MB upload on Phone (memory).** Setup: put a 300 MB file in the vault on Phone. Action: sync with the app in front. Expected: the upload finishes (progress moves steadily, one part at a time), the app is not closed by the system for memory, and the file on dosya matches its size.

## 6. Account and copy

- [ ] **Signed out card.** Setup: clear the key. Expected: the account card shows "Sign up free" and the link opens with `utm_source=obsidian-plugin`; the plugin shows no other promotion.
