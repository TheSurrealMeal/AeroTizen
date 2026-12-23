# AeroTizen on the 2026 Samsung U8000H

This branch is an unofficial build of [AeroTizen](https://github.com/helalaou/AeroTizen) 3.7.0 for one TV, the 2026
Samsung U8000H with Tizen 10. The current version is 3.7.107. It has all of the original's changes up to
[d59ff50](https://github.com/helalaou/AeroTizen/commit/d59ff5067096b98b3513c51a91eb8d989cbcc3a6) from December 22, 2026.
`main` in this fork is the original, without the changes for this TV.

It was made for and tried on a UN55U8000HFXZA with firmware T-X22UDHAKUC-0100-REL-202609211801 and a PlayStation 5. It
may work on other Samsung TVs with Tizen 10, but nobody has tried that.

## What it adds

- The launcher opens by itself after standby and after a restart of the TV, and comes back when you press Home in an app.
- A PlayStation 5 that switches the TV on gets the screen. When it is switched off, the launcher comes back. Nothing
  covers a game.
- Two helpers look after each other, because this TV ends the launcher and its helper behind an app that is open for long.
- Updates take over without a restart of the TV, from 3.7.104 on.
- **Settings > TV check** shows what the TV tells the launcher, in one photo. The log says more:
  [docs/diagnostics.md](../docs/diagnostics.md).
- The network symbol can be selected, and the weather photos say what they are waiting for.

There is one commit for each version, and [launcher/CHANGELOG.md](../launcher/CHANGELOG.md) says what changed and why.

## On the real TV

| What you do                              | What happens                                                             | Seen with        |
| ---------------------------------------- | ------------------------------------------------------------------------ | ---------------- |
| Switch the TV off and on with the remote | Launcher after 3 to 4 seconds                                            | 3.7.102          |
| Restart the TV                           | Antenna input, then the launcher by itself after 1 minute 20 seconds     | 3.7.104          |
| Wake the TV with the PS5                 | 10 to 15 seconds of black screen, a moment of the launcher, then the PS5 | 3.7.105          |
| Switch the PS5 off                       | Launcher after 6 seconds, and the antenna input until then               | 3.7.105          |
| Play on the PS5                          | Nothing covered it for 1 hour 40 minutes and for 53 minutes              | 3.7.103, 3.7.105 |
| Press Home in Netflix or Prime Video     | Launcher after 4 to 6 seconds                                            | 3.7.101          |
| Switch it on after hours in an app       | Antenna input and no launcher, the first time that was tried             | 3.7.105          |

3.7.107 is meant to put the last one right. Like 3.7.106, it has only been on the simulated TV so far.

## Build and test

You need Node 22, Python 3 with `cli/requirements.txt`, Chrome and `zip`. Run everything from the top folder.

```
npm ci
u8000h/pack.sh
```

This writes `AeroTizen-U8000H.wgt` and `Set up TV.command` to `build/u8000h/out`. For a new version, raise
`launcher/version.txt` and `launcher/config.xml` and add an entry to `launcher/CHANGELOG.md` first.

| Command                                                                                                    | What it shows                                                          |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `npm test`, `npm run test:components`, `npm run test:service`                                              | The project's own tests, extended for this TV                          |
| `npx playwright test -c u8000h/tests/playwright.config.cjs`                                                | The project's browser tests with the installed Chrome                  |
| `node u8000h/tests/simulated-tv.js build/u8000h/package/service 1 120 --real --no-boot --wakes --new-page` | 120 random evenings on a simulated U8000H, in half a minute            |
| The same with `--ends --movies --new-start` and without `--wakes`                                          | Evenings with movies, on which the TV ends the page and the helpers    |
| `node u8000h/tests/page-ps5.js build/u8000h/package`                                                       | The real page and helper together with a PS5. Also with `--late`       |
| `node u8000h/tests/page-ended.js build/u8000h/package`                                                     | The real page and helpers while the TV ends one helper after the other |
| `node u8000h/tests/page-update.js <old package> build/u8000h/package`                                      | An update without a restart. Unzip an older `.wgt` for the old package |
| `u8000h/tests/rehearse-update.sh <old version>`                                                            | The whole setup window, with the installer's own code and a pretend TV |

With 3.7.107, all of them pass. The simulated TV has more situations, such as power cuts and a TV that answers nothing
for a while after it has started. They are listed at the top of [tests/simulated-tv.js](tests/simulated-tv.js). In nine of
them, with 300 evenings each, 3.7.107 did as well as 3.7.106. With `--ends --movies --restarts=0.8`, a TV that starts only
four of five helpers again, Home led back to the launcher after all 554 movies of 100 evenings. With 3.7.105 it did so
after 295 of 567.

## Install from a Mac

1. Switch on Developer mode on the TV, as the original's README says.
2. Put these into one folder:
   - `AeroTizen-U8000H.wgt` and `Set up TV.command` from `build/u8000h/out`
   - [mac/Open launcher.command](mac/Open%20launcher.command)
   - `aerotizen-3.2.3-macos-arm64.tar.gz`, the installer from the
     [original's releases](https://github.com/helalaou/AeroTizen/releases)
   - `partner-certificate-1.0-macos-arm64.tar.gz` from `u8000h/partner-certificate/build.sh`. Put its checksum into
     `PARTNER_ARCHIVE_SHA` in `Set up TV.command`
3. Double-click **Set up TV**. It finds the TV, opens Samsung's sign-in page for the certificates, installs the launcher,
   and then saves the TV's log for an hour. `python3 u8000h/readlog.py tv-log.zip` shows that log.

The TV wants two things from the certificates. An ordinary one is enough to install the launcher. It only starts the
launcher's helper by itself after a restart if the package is signed with a partner certificate, and it only takes an
update that has the same author certificate. `partner-certificate` gets that second certificate for the same author.
Version 3.3.0 of the original's installer can create partner certificates too, so this program may no longer be needed
once the setup file uses that version.

## Take over changes from the original

Update `main` with GitHub's "Sync fork", then merge it into this branch. Conflicts are likely in `service/index.ts`,
`services/createHomeWatcherService.ts`, the Settings menu and the translations. Git does not notice these:

- A new language needs the texts of this branch too, or they are missing in it.
- A new Settings page has to fit into the menu, which shows all pages and Samsung Home without scrolling.
- `createWeatherService.ts` has to call `failed()` wherever the original gives up, or the weather stays away after standby.
- The helper takes a `/watch` while it still loads, where the original refuses it. So it does not report `homeReady`, and
  the page has nothing to wait for.
- Nothing may open the launcher over a console. Where the original calls `launchSelf`, this helper goes through `reclaim`,
  which looks at the inputs first.
- On Tizen 10, the original starts the helper with `wrt:service` first. Here that only comes when AppControl has failed.
- What the helper reads from its private folder has to go through `createPrivateFolder`, or it can wait for ever.

Then run the simulated TV with `--json` for the last version and the new one. If the numbers differ, find out why before
the new version goes on the real TV.

## How it works

The page is what you see, and only the page can switch the TV to an input. The helper runs in the background, asks the TV
what is on screen, and opens the launcher when Samsung's Home, the antenna input or nothing is there. They talk over
`127.0.0.1:47790`.

There are two helpers with the same code, `DclHome001.Watcher` and `DclHome001.Spare`. The one that has the port does the
work. The other one waits for the port and says every five seconds that it is there. When the TV ends one, the other one
carries on within half a second. If the TV does not start the first one again, the other one asks for that. It keeps the
two starts at least three minutes apart, so that the TV does not end both at the same time.

| Part                                  | Where in `launcher/src`                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| When to open the launcher             | `service/index.ts`: `tick`, `watchInput`, `openAfterStandby`, `openAfterPowerOn`, `needsLauncher` |
| Which devices are on                  | `service/createInputMonitor.ts`                                                                   |
| What survives a restart of the helper | `service/createWatcherSession.ts`, `service/openHomeStore.ts`, `service/createPrivateFolder.ts`   |
| The second helper                     | `service/spare.ts`, `service/createCompanion.ts`                                                  |
| Starting a helper from the page       | `services/createHomeWatcherService.ts`                                                            |
| How long no helper was running        | `service/createLifeSign.ts`                                                                       |
| Making room after an update           | `service/createUpdateCheck.ts`                                                                    |
| Putting the PS5 on screen             | `services/createInputsService.ts`: `awaitConsole`, `noticeConsoles`, `openConsole`                |
| Noticing that the TV was in standby   | `services/createHomeWatcherService.ts`                                                            |
| Handing over to an app or input       | `platform/tizen/createNativeNavigation.ts`                                                        |
| The TV check page                     | `settings/services/createTvCheck.ts`, `describeTvCheck.ts`                                        |

## What this TV does

- In standby it freezes the helper and the page. After switch-on, the helper runs again 2 to 4 seconds before the TV calls
  itself "on", often while the screen is still black.
- For about 20 seconds after waking up, it answers slowly or not at all. Its call to open the launcher holds the helper up
  for about 2 seconds, so the page must not wait for the helper then.
- After a restart, it starts the helper only after about 87 seconds.
- About 40 seconds after a big app has opened, it closes the launcher page. From then on it ends the helper ten minutes
  after each start, and starts it again within 1 to 3 seconds. In one test, that went well eleven times in a row. Another
  time it did not, and the TV was left without a launcher. Nobody knows yet what makes the difference.
- `wrt:service` in the page starts the helper twice: one copy that goes away when an app opens, and a second later one that
  the TV looks after. Only the second one stays.
- That second copy asks three times for its private folder as it starts. The second question leads to nothing and the third
  one is answered. This is why the log of that copy was never saved before 3.7.107.
- When a PS5 switches it on, it stays on the input that it had, or switches behind the launcher. It lists the PS5 as on
  only when the picture comes in.
- When the PS5 is switched off, it goes to the antenna input by itself.
- "On" in its list of inputs only means that a device is on. `tvwindow.getSource("MAIN")` in the page says which input is
  set.
- It tells the page at once when a device goes on or off, even behind another app. The helper has to ask.
- Its local API knows store apps by their number and the launcher as `DclHome001.Home`, but none of Samsung's Home IDs.
- App buttons on the remote, such as Netflix, do not switch it on.

## Known gaps

- Home does not lead back to the launcher from apps without a known store number, and not from a console or live TV,
  because the TV does not say when Samsung's Home is open.
- The launcher may cover an input that you pick in Samsung's Source menu. Pick it again and it stays.
- If a console loses its picture for more than 3 seconds, the launcher takes it for switched off. It gives the screen back
  when the picture returns, and waits longer from then on.
- Just after the TV has started, Home leads back from an app only once the helper has seen that app on screen.
- If the TV ever ends both helpers and starts neither again, the launcher has to be opened from Apps once. The TV check page
  and the log then say since when there was no helper.

## Credits

AeroTizen is by Hamza El Alaoui and its contributors, under the [MIT License](../LICENSE), which also covers the changes
here. The first commit on this branch is by NyiriOwner, an early version of the original's pull request 445. This build is
not connected to AeroTizen or Samsung.
