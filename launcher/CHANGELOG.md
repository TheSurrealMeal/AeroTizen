# Changelog

## 3.7.109 (2026-12-24)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. With 3.7.108, the launcher was there after a long evening and a night. But the TV had started both services at the same moment after the installation, so it also ended both at the same moment, every ten minutes for two hours. And after almost three hours in an app, the launcher took 13 seconds to come back.


### Bug Fixes

* **service:** when the TV would end both services at almost the same time, the one that waits starts anew a few minutes later. From then on, one of them is always there to take over
* **service:** ask the TV only once to open a launcher that it has to start anew, and ask it little else until the launcher is on screen. A second request makes the page load from the beginning
* **service:** close a launcher that is still starting when somebody opens an app with its button on the remote. It covered the app until now. If it comes up all the same, the app is opened again, also when the launcher took longer than five seconds
* **service:** close the launcher page also behind an app that the TV does not know, so that it does not take both services with it
* **service:** log how much memory was free when the launcher was opened

## 3.7.108 (2026-12-23)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. With 3.7.107, the TV ended the launcher and both services at the same moment behind YouTube, and nothing brought the launcher back. The launcher page was still open behind the app then. After it had been closed from a computer, the same TV ended only one service at a time and started it again, and the other one took over within a second.


### Bug Fixes

* **service:** on Tizen 10, close the launcher page once an app has been on screen for about 20 seconds. Home in the app then opens the launcher anew, which takes a moment longer. A shorter look into an app leaves the page open, and so do consoles, Live TV and Samsung Home
* **service:** log how much memory was free when no service was left, and the process of each service
* **service:** IP Control asks for its folder together with the rest of the service. Its own question led to nothing in a service that the TV starts by itself, so the launcher waited for its answer in vain

## 3.7.107 (2026-12-23)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. Behind an app that had been open for more than an hour, the TV had ended both the launcher and its service. Nothing brought the launcher back then, not Home and not the power button.


### Features

* **service:** add a second service that runs the same code and waits. When the TV ends one of the two, the other one takes over within a second and has the TV start the first one again. The TV looks at its background services every ten minutes, so the two never start within three minutes of each other
* **settings:** the TV check page says whether the second service is ready


### Bug Fixes

* **launcher:** on Tizen 10, start the service in the way that lets it stay in the background. The other way also starts a copy that the TV ends as soon as an app opens, and is only used when the TV does not do the first one
* **launcher:** wait for the second service to take over before asking the TV for a new one, and do not ask for one while the service is only too busy to answer. This also opens an app about three seconds sooner when the TV has just ended the service
* **service:** a copy that waits takes over after half a second instead of three
* **service:** keep the log of a service that the TV starts by itself. Its first question about its folder leads to nothing there, so it asks twice at once, and again until the TV answers
* **service:** keep the last 200 events of the service, no matter how much the launcher page logs
* **service:** log how long no service was running, and do not log everything the TV says again each time the TV restarts the service

## 3.7.106 (2026-12-23)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. Adds the 29 changes that the original made after 3.7.0, up to [d59ff50](https://github.com/helalaou/AeroTizen/commit/d59ff5067096b98b3513c51a91eb8d989cbcc3a6).


### Features

* **settings:** from the original: a Bluetooth page to pair, name and remove devices
* **settings:** from the original: an About this TV page with the model, software, memory, storage and network
* **launcher:** from the original: say what AeroTizen does on the About page, and in All apps how to add an app to Home
* **launcher:** from the original: US and UK English, each with its own spelling


### Bug Fixes

* **service:** from the original: hold the boot launch while an app that the launcher opened is on screen, and return on Home even before the TV has said what type it is. This replaces the early version of that fix
* **service:** leave a console alone that takes the screen while the boot launch is held
* **weather:** from the original: ask two more services for the location when the first one does not give it. When none does, try again soon, as after any other failure
* **launcher:** from the original: large app icons and wide banners fill their tile, and more streaming apps have Samsung's artwork
* **launcher:** from the original: clearer names and hints for the app store tile, Home apps and Continue Watching
* **settings:** make the rows of the menu a little lower, so that all pages and Samsung Home still fit without scrolling

## 3.7.105 (2026-12-22)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. Based on the first evening with 3.7.104, on which a PlayStation 5 that switched the TV on got the screen each time.


### Bug Fixes

* **launcher:** put a console that switched the TV on on screen about a second after the TV lists it, instead of two to five. The launcher no longer waits for the service, which can answer nobody for seconds after standby, and looks at the inputs every second or so
* **service:** open the launcher about 4 seconds after a console is switched off instead of 10. A U8000H shows its empty antenna input until then. A console that was only off for a moment gets the screen back and more time from then on
* **service:** always open the launcher when a console switches the TV on. The TV leaves the console's input as soon as the console is switched off, so it cannot be trusted to come back on it
* **service:** leave a console alone that takes the screen by itself once the TV has settled
* **service:** do not read the inputs while the TV wakes up, which holds up the service and the TV, and save its state in the background
* **service:** a service that the TV restarts right after switch-on does not take a device that was on all along for one that has just come on
* **service:** log when something held up the service while the TV woke up, and when a console had only dropped its signal

## 3.7.104 (2026-12-22)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. A PlayStation 5 that switches a U8000H on leaves it on the input that it had before.


### Features

* **launcher:** put a console on screen that switched the TV on, and one that is switched on while the launcher is on screen, unless the TV does it first. Try again if the TV does not do it at once
* **service:** after an update, make room for the new version of the service without a restart of the TV. This works from this version on


### Bug Fixes

* **service:** open the launcher when a console switches the TV on, so that it can put the console on screen, instead of leaving the screen to the TV's own input. Only a console that the launcher had last put on screen is left alone, because the TV comes back on that
* **service:** open the launcher a few seconds earlier when the TV was switched off during a game
* **service:** do not wait for the inputs after standby where they cannot change anything
* **service:** log which input the TV itself is set to

## 3.7.103 (2026-12-22)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. Based on the first day on a real U8000H.


### Features

* **home:** the network symbol can be selected, and says which network the TV uses and how strong the signal is
* **settings:** say why there is no weather photo, and let its location be set while the header shows no weather


### Bug Fixes

* **service:** open the launcher about 4 seconds after the TV is switched on instead of 8. It no longer waits in case an app button switched the TV on, which a U8000H does not do, and asks the busy TV only what it needs to know
* **service:** bring the launcher back at once when the TV's own start screen comes up over it
* **service:** never open the launcher a second time while the TV is still opening it
* **launcher:** give the screen to a console that switched the TV on when the TV notices it late
* **weather:** refresh as soon as the launcher is back after standby, and try again within seconds of a failure, instead of up to 20 minutes later
* **backgrounds:** keep the last weather photo until the next reading, instead of showing the wallpaper in between
* **backgrounds:** make the cloudy photo look overcast

## 3.7.102 (2026-12-22)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release. Based on the first evening on a real U8000H.


### Bug Fixes

* **service:** open the launcher within about 7 seconds of standby instead of 17, on a TV that answers slowly when it wakes up
* **service:** leave an app alone when its button on the remote switched the TV on
* **service:** read the inputs correctly while the TV wakes up, so that a console that switched it on keeps the screen
* **service:** give the screen back to an app that is opened while the launcher is on its way
* **service:** return from an app without waiting for apps that cannot open by themselves
* **service:** remember which apps were in memory when the TV restarts the service
* **service:** after a power-on, look at every app before the launcher opens, because the TV starts the service up to a minute late and people do not wait for it
* **service:** open the launcher once after a power-on, while it is still starting
* **service:** keep the Art Mode check on a Tizen 10 Frame that answers late after a power-on
* **service:** log when the TV can list its inputs again
* **launcher:** start the service again when the TV ends it behind an open app

## 3.7.101 (2026-12-22)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release.


### Features

* **settings:** add a TV check page that shows what the TV tells the launcher, in one photo
* **service:** log what the TV answers about apps, inputs, power and Samsung Home, in terms that log reports let through


### Bug Fixes

* **service:** leave an app alone when it is opened with its button on the remote during another app
* **service:** return from Home on a TV that takes more than 0.7 seconds for each answer
* **service:** return from Home on a TV that does not know the launcher, or always gives the same answer about it
* **service:** stop reopening the launcher every two seconds on a TV that calls it hidden while it is on screen
* **service:** take a last look at running apps before the launcher opens
* **launcher:** tell the service which HDMI devices are on, for a TV that does not tell a background service

## 3.7.100 (2026-12-21)

Private build for the 2026 Samsung U8000H (Tizen 10), based on 3.7.0. Not an AeroTizen release.


### Bug Fixes

* **launcher:** let the TV start the background service (`allow.bgservice`)
* **launcher:** open an app or input within 4 seconds when the service does not answer
* **service:** remember what is on screen when the TV restarts the service, and take over when it ends the active copy
* **service:** give way to a console that is switched on, and return when the device behind an open input is switched off
* **service:** never open the launcher while the TV is in standby, and open it again afterwards
* **service:** return from Home when Samsung starts YouTube in the background
* **service:** leave an app alone while it is still loading or the TV is too busy to answer
* **service:** answer the launcher before writing to storage


### Performance

* **service:** ask the TV for far fewer app statuses
* **launcher:** start without animations, unused HDMI ports, weather and automatic update checks

## [3.7.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.6.0...launcher-v3.7.0) (2026-12-15)


### Features

* **launcher:** give Cinema two screens ([#390](https://github.com/helalaou/AeroTizen/issues/390)) ([2fabe9d](https://github.com/helalaou/AeroTizen/commit/2fabe9de52f9869a8d5bb0a349870871b7e79065))


### Bug Fixes

* **launcher:** add Middle East streaming app IDs and a Jellyfin name match ([#428](https://github.com/helalaou/AeroTizen/issues/428)) ([fd398c7](https://github.com/helalaou/AeroTizen/commit/fd398c77a7222d2b435d757a546902de9cd0fc01))

## [3.6.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.5.1...launcher-v3.6.0) (2026-12-10)


### Features

* **launcher:** add RaiPlay and Mediaset Infinity artwork IDs ([#420](https://github.com/helalaou/AeroTizen/issues/420)) ([b1f91d9](https://github.com/helalaou/AeroTizen/commit/b1f91d9f48a3c291e9825b078e0f5c0518d2acb9))
* **launcher:** show Apple Music and Samsung Browser in All apps ([#421](https://github.com/helalaou/AeroTizen/issues/421)) ([1458b4b](https://github.com/helalaou/AeroTizen/commit/1458b4bf8feffae714eb3454586a540b78353fa8))


### Bug Fixes

* **cli:** record SDB evidence after SDK timeouts ([#411](https://github.com/helalaou/AeroTizen/issues/411)) ([f0767f0](https://github.com/helalaou/AeroTizen/commit/f0767f0239c8bb111d28a6fe6ae5acbe79d71320))

## [3.5.1](https://github.com/helalaou/AeroTizen/compare/launcher-v3.5.0...launcher-v3.5.1) (2026-12-07)


### Bug Fixes

* **launcher:** add Globoplay app ID ([#400](https://github.com/helalaou/AeroTizen/issues/400)) ([fb73008](https://github.com/helalaou/AeroTizen/commit/fb7300801d94cec94d5aa06a0538bae66b3686e7))
* **launcher:** add Prime Video artwork mapping for 2019 TVs ([#407](https://github.com/helalaou/AeroTizen/issues/407)) ([957094b](https://github.com/helalaou/AeroTizen/commit/957094b37eebc7d5d67f4b463eaec10466319341))

## [3.5.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.4.0...launcher-v3.5.0) (2026-12-04)


### Features

* **launcher:** add a clock position setting ([#373](https://github.com/helalaou/AeroTizen/issues/373)) ([f117b6e](https://github.com/helalaou/AeroTizen/commit/f117b6e4344ed4fe89a195eeb123cad717c5ba39))
* **launcher:** add German translation ([#380](https://github.com/helalaou/AeroTizen/issues/380)) ([2b13373](https://github.com/helalaou/AeroTizen/commit/2b133736c987e625d2abb41748d2e7e35f06cc7c))
* **launcher:** add opt-in Swiss German (gsw) translation ([#381](https://github.com/helalaou/AeroTizen/issues/381)) ([1f5daae](https://github.com/helalaou/AeroTizen/commit/1f5daaea1c85fcae86689404e5901c29947ee6ea))


### Bug Fixes

* **launcher:** add CANAL+ and france.tv app IDs ([#374](https://github.com/helalaou/AeroTizen/issues/374)) ([30f5299](https://github.com/helalaou/AeroTizen/commit/30f529982147fb4fb75c69a2a69552bc4fdc0fee))
* **launcher:** Adjust "Mint" theme focus colors ([#370](https://github.com/helalaou/AeroTizen/issues/370)) ([5963af6](https://github.com/helalaou/AeroTizen/commit/5963af6606fc21cf16770b75ef1e0579d0058674))
* **launcher:** also watch an app's store ID ([#395](https://github.com/helalaou/AeroTizen/issues/395)) ([601744c](https://github.com/helalaou/AeroTizen/commit/601744c3925a928b3096ded3701935843cab9b08))
* **launcher:** ignore background apps when Home leaves a seen app ([#394](https://github.com/helalaou/AeroTizen/issues/394)) ([8537e82](https://github.com/helalaou/AeroTizen/commit/8537e821a7913ed5df0ed350b99ddb35f3fc9cae))
* **launcher:** run the watcher only in the service instance that owns its port ([#393](https://github.com/helalaou/AeroTizen/issues/393)) ([e104ca4](https://github.com/helalaou/AeroTizen/commit/e104ca4ea722103b132eac023bdb6213e800b837))
* **launcher:** show full square artwork for Luna, Workspace and Xbox ([#388](https://github.com/helalaou/AeroTizen/issues/388)) ([28967d9](https://github.com/helalaou/AeroTizen/commit/28967d90861c91611a2d6fc35bca13da77b3a6b4))
* **launcher:** use a new connection for each TV API request ([#392](https://github.com/helalaou/AeroTizen/issues/392)) ([b04cf0f](https://github.com/helalaou/AeroTizen/commit/b04cf0f8484d5bb202725eeed2c754e4dd0c8814))

## [3.4.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.3.2...launcher-v3.4.0) (2026-11-23)


### Features

* **demo:** add real Continue Watching titles and fix Firefox spacing ([#330](https://github.com/helalaou/AeroTizen/issues/330)) ([85aaa7a](https://github.com/helalaou/AeroTizen/commit/85aaa7a75d4ff9e3d9285b2fab3d66cbb94630f7))
* **launcher:** add Cinema Home layout ([#312](https://github.com/helalaou/AeroTizen/issues/312)) ([274f1d1](https://github.com/helalaou/AeroTizen/commit/274f1d1f49a8fcac31ca4855be05f54834db4260))
* **launcher:** add Cinemeta backdrops in Cinema ([#313](https://github.com/helalaou/AeroTizen/issues/313)) ([deeaf74](https://github.com/helalaou/AeroTizen/commit/deeaf74155d71ecacefb8f70231349b9137a7929))
* **launcher:** add Continue Watching cover art ([#315](https://github.com/helalaou/AeroTizen/issues/315)) ([21e2ecf](https://github.com/helalaou/AeroTizen/commit/21e2ecf48dc59f084cb243da3fb2287ea71a5841))
* **launcher:** add Home section heading toggles ([#309](https://github.com/helalaou/AeroTizen/issues/309)) ([19d2512](https://github.com/helalaou/AeroTizen/commit/19d2512aec962659dd525b5ed5091c752c843d5a))
* **launcher:** add three smaller app sizes ([#317](https://github.com/helalaou/AeroTizen/issues/317)) ([ae58929](https://github.com/helalaou/AeroTizen/commit/ae5892953e4b8978f78b935a01915fbd57bcfd2a))


### Bug Fixes

* **launcher:** keep Home return responsive when the TV API is slow ([#273](https://github.com/helalaou/AeroTizen/issues/273)) ([e2600a3](https://github.com/helalaou/AeroTizen/commit/e2600a3ada1eb00e122502534ddb91a624494e32))
* **launcher:** remove button styling from the Halo network icon ([#311](https://github.com/helalaou/AeroTizen/issues/311)) ([59d00af](https://github.com/helalaou/AeroTizen/commit/59d00af4ced764ec652c81b257abb55c58eadca9))

## [3.3.2](https://github.com/helalaou/AeroTizen/compare/launcher-v3.3.1...launcher-v3.3.2) (2026-11-19)


### Bug Fixes

* **launcher:** report IP Control failures in support logs ([#306](https://github.com/helalaou/AeroTizen/issues/306)) ([6be4ca8](https://github.com/helalaou/AeroTizen/commit/6be4ca82a727b58241a751c6fce9fc619ff89103))

## [3.3.1](https://github.com/helalaou/AeroTizen/compare/launcher-v3.3.0...launcher-v3.3.1) (2026-11-18)


### Bug Fixes

* **launcher:** align settings navigation across uneven rows ([#298](https://github.com/helalaou/AeroTizen/issues/298)) ([a83bae6](https://github.com/helalaou/AeroTizen/commit/a83bae6e23c81b10115264be024ed56c4a0af26b))
* **launcher:** keep settings focus rings smooth and visible ([#299](https://github.com/helalaou/AeroTizen/issues/299)) ([1d96da8](https://github.com/helalaou/AeroTizen/commit/1d96da810454ad7bd3f27e15181fc695864bc234))

## [3.3.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.2.0...launcher-v3.3.0) (2026-11-18)


### Features

* **launcher:** add the Amethyst interface theme ([#271](https://github.com/helalaou/AeroTizen/issues/271)) ([f98ee01](https://github.com/helalaou/AeroTizen/commit/f98ee01d0923de7ed1a2882aa2a775b5df0e54db))
* **launcher:** add the Frost interface theme ([#291](https://github.com/helalaou/AeroTizen/issues/291)) ([7a6f479](https://github.com/helalaou/AeroTizen/commit/7a6f4798c6f1227dbfb48784ec8aeb4d9bd36af7))
* **launcher:** add the Halo interface theme ([#285](https://github.com/helalaou/AeroTizen/issues/285)) ([be1cdbf](https://github.com/helalaou/AeroTizen/commit/be1cdbf423d8ab644257f316cef12658df75210c))
* **launcher:** add the Mint interface theme ([#283](https://github.com/helalaou/AeroTizen/issues/283)) ([d1f1b5d](https://github.com/helalaou/AeroTizen/commit/d1f1b5dc01d4f621e8619da8e5d19077be9c99fa))
* **launcher:** add the Pop interface theme ([#289](https://github.com/helalaou/AeroTizen/issues/289)) ([1f6f675](https://github.com/helalaou/AeroTizen/commit/1f6f6757f5fcf284a1232a0d2725d9ae10c980b4))
* **launcher:** let a theme set the dimming of unselected app cards ([#286](https://github.com/helalaou/AeroTizen/issues/286)) ([f4bd7b0](https://github.com/helalaou/AeroTizen/commit/f4bd7b011439f2ccaaf048054fb4054d358eabd7))
* **launcher:** unify settings controls and themed toggles ([#295](https://github.com/helalaou/AeroTizen/issues/295)) ([bb68e64](https://github.com/helalaou/AeroTizen/commit/bb68e64b8b6cb15cfcb68952c4df1920661e261d))


### Bug Fixes

* **launcher:** align toggle sizing and keep Fireplace text white ([#296](https://github.com/helalaou/AeroTizen/issues/296)) ([4a3bd82](https://github.com/helalaou/AeroTizen/commit/4a3bd829bb77c9c68295931fa96700cefc7984a0))
* **launcher:** always use Samsung viewer for HDMI playback ([#294](https://github.com/helalaou/AeroTizen/issues/294)) ([da8db68](https://github.com/helalaou/AeroTizen/commit/da8db68ed4a7b082f0de45c18bd2ba3360d59e75))
* **launcher:** fill All apps rows with page-specific sizes ([#293](https://github.com/helalaou/AeroTizen/issues/293)) ([b83428f](https://github.com/helalaou/AeroTizen/commit/b83428f6ee1a7fb990f8e38b4d325e7f8babb9a7))
* **launcher:** keep Amethyst's input cards concentric with their bar ([#282](https://github.com/helalaou/AeroTizen/issues/282)) ([9d74971](https://github.com/helalaou/AeroTizen/commit/9d749712ef291dad231d5acad2d9f2454102bf25))
* **launcher:** keep the header status clear of the tabs ([#272](https://github.com/helalaou/AeroTizen/issues/272)) ([e58d1c0](https://github.com/helalaou/AeroTizen/commit/e58d1c0efd7b2469cf8242d11a0271a1fe62367a))

## [3.2.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.1.0...launcher-v3.2.0) (2026-11-15)


### Features

* **launcher:** add the Gloss interface theme ([#261](https://github.com/helalaou/AeroTizen/issues/261)) ([a4429ec](https://github.com/helalaou/AeroTizen/commit/a4429ec18f359b4c6a56a75029c8d12c70e91479))
* **launcher:** check for updates more often and add a Check for updates button ([#240](https://github.com/helalaou/AeroTizen/issues/240)) ([d3d734a](https://github.com/helalaou/AeroTizen/commit/d3d734ae597da65c7e32a05c8172bb2b29b36271))
* **launcher:** share app cards and fix action menu spacing ([#256](https://github.com/helalaou/AeroTizen/issues/256)) ([a606860](https://github.com/helalaou/AeroTizen/commit/a6068601fe2de09324df6271edc3a14f0323cb97))
* **launcher:** target Chromium 63 ([#269](https://github.com/helalaou/AeroTizen/issues/269)) ([12b596d](https://github.com/helalaou/AeroTizen/commit/12b596dc81068eb21d6813ad648363a815bb78c8))


### Bug Fixes

* **demo:** keep Samsung Home simulation in preview adapter ([#247](https://github.com/helalaou/AeroTizen/issues/247)) ([4bb493f](https://github.com/helalaou/AeroTizen/commit/4bb493f7c8c1df31a994204badabc5b3e3203a13))
* **launcher:** give Home section titles room above the focus ring ([#244](https://github.com/helalaou/AeroTizen/issues/244)) ([273591a](https://github.com/helalaou/AeroTizen/commit/273591a804a6679ea443acbba5921367dd1a9f85))
* **launcher:** keep long Settings labels inside their boxes ([#245](https://github.com/helalaou/AeroTizen/issues/245)) ([9b5ac35](https://github.com/helalaou/AeroTizen/commit/9b5ac3556f03c894bd58560dc2b5c11dab094a7e))
* **launcher:** keep the add-apps card's text inside the card ([#249](https://github.com/helalaou/AeroTizen/issues/249)) ([28c5ae5](https://github.com/helalaou/AeroTizen/commit/28c5ae5daf6b671ef7209ebc1462494bcce3f9cd))
* **launcher:** keep the Settings title variables off section titles ([#246](https://github.com/helalaou/AeroTizen/issues/246)) ([d16ed4b](https://github.com/helalaou/AeroTizen/commit/d16ed4bd6c81bf11b84b1283e85fd3cc917c68ab))
* **launcher:** open Samsung store and put Add apps first on All apps ([#251](https://github.com/helalaou/AeroTizen/issues/251)) ([6c707cc](https://github.com/helalaou/AeroTizen/commit/6c707cc58ef6546baf0fb605a7ff3e19a98f1a97))
* **launcher:** space flex children without gap for Chromium 69 ([#257](https://github.com/helalaou/AeroTizen/issues/257)) ([c10b774](https://github.com/helalaou/AeroTizen/commit/c10b7748bc619ba3ec1158a9ee764ba8437b14c1))
* **launcher:** switch to recognised standby HDMI devices so CEC can wake them ([#267](https://github.com/helalaou/AeroTizen/issues/267)) ([69b9bcc](https://github.com/helalaou/AeroTizen/commit/69b9bccedab071200631c82770d2cc6c3c79d57e))


### Performance Improvements

* **launcher:** stop animating the input card background ([#243](https://github.com/helalaou/AeroTizen/issues/243)) ([3cb3bb0](https://github.com/helalaou/AeroTizen/commit/3cb3bb0e2ea62eb52431efbd42aa4994b9790ca2))

## [3.1.0](https://github.com/helalaou/AeroTizen/compare/launcher-v3.0.0...launcher-v3.1.0) (2026-11-12)


### Features

* **launcher:** let the clock follow the weather location's time zone ([#237](https://github.com/helalaou/AeroTizen/issues/237)) ([07b8376](https://github.com/helalaou/AeroTizen/commit/07b8376f6671c64fd7798754e798a557944fb71a))

## [3.0.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.7.0...launcher-v3.0.0) (2026-11-12)


### ⚠ BREAKING CHANGES

* **launcher:** remove settings migrations ([#231](https://github.com/helalaou/AeroTizen/issues/231))

### Features

* **demo:** publish a live launcher preview on GitHub Pages ([#221](https://github.com/helalaou/AeroTizen/issues/221)) ([0df7df7](https://github.com/helalaou/AeroTizen/commit/0df7df78a779bdb7f57e1b65b898e050bf3a5db5))
* **launcher:** add a fallback for missing HDMI inputs ([#186](https://github.com/helalaou/AeroTizen/issues/186)) ([7df18bc](https://github.com/helalaou/AeroTizen/commit/7df18bc8e822c0b135afdd6bc03f40912534423f))
* **launcher:** add Brazilian Portuguese translation ([#195](https://github.com/helalaou/AeroTizen/issues/195)) ([2564ffa](https://github.com/helalaou/AeroTizen/commit/2564ffae3aae0b59115b90a3cb5bcb58a3150871))
* **launcher:** add five gradient backgrounds ([#224](https://github.com/helalaou/AeroTizen/issues/224)) ([110b8be](https://github.com/helalaou/AeroTizen/commit/110b8bea58fb801a65552e1b795096e83aeba7c2))
* **launcher:** add the Stage animated background ([#227](https://github.com/helalaou/AeroTizen/issues/227)) ([c85e771](https://github.com/helalaou/AeroTizen/commit/c85e771c02a6ecb7192a88f45e5ce7161e108cf2))


### Bug Fixes

* **launcher:** add Crunchyroll, HBO Max and Twitch app IDs ([#198](https://github.com/helalaou/AeroTizen/issues/198)) ([db6c24c](https://github.com/helalaou/AeroTizen/commit/db6c24c78396c37324e13a83b29ba020d1bf478d))
* **launcher:** group update details in About ([#207](https://github.com/helalaou/AeroTizen/issues/207)) ([14cb4e3](https://github.com/helalaou/AeroTizen/commit/14cb4e31a2e13c7aee47b221478220a6e94c008f))
* **launcher:** offer Samsung viewer for HDMI playback ([#127](https://github.com/helalaou/AeroTizen/issues/127)) ([9863286](https://github.com/helalaou/AeroTizen/commit/9863286bdd7ae26e2e2676e66a52c8d62b9fea60))
* **launcher:** recover from disconnected HDMI inputs ([#200](https://github.com/helalaou/AeroTizen/issues/200)) ([69046c1](https://github.com/helalaou/AeroTizen/commit/69046c17afaa8d622d20d5f84958df5220f47827))
* **launcher:** recover watcher startup and Home return on Tizen 10 ([#193](https://github.com/helalaou/AeroTizen/issues/193)) ([fc773a8](https://github.com/helalaou/AeroTizen/commit/fc773a8ee361d16ff0b3cf2aecc610ca09350056))
* **launcher:** skip /leave in Native Home ([#184](https://github.com/helalaou/AeroTizen/issues/184)) ([ddfc9c5](https://github.com/helalaou/AeroTizen/commit/ddfc9c5634646389f9787e5ba3dcae00d915d71b))


### Performance Improvements

* **launcher:** reduce navigation and rendering work ([#201](https://github.com/helalaou/AeroTizen/issues/201)) ([2c59815](https://github.com/helalaou/AeroTizen/commit/2c59815593eec5b5a427551ac75ba23c587cef93))


### Code Refactoring

* **launcher:** remove settings migrations ([#231](https://github.com/helalaou/AeroTizen/issues/231)) ([3be327f](https://github.com/helalaou/AeroTizen/commit/3be327fd262e661747b46dbea7a72f4027a53f8c))

## [2.7.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.6.0...launcher-v2.7.0) (2026-11-07)


### Features

* add Stremio Continue Watching on rooted TVs ([#141](https://github.com/helalaou/AeroTizen/issues/141)) ([0d188b7](https://github.com/helalaou/AeroTizen/commit/0d188b782b3ee1e2478ca7da07f75ed701548316))
* **i18n:** add Italian launcher translation ([#27](https://github.com/helalaou/AeroTizen/issues/27)) ([4db4421](https://github.com/helalaou/AeroTizen/commit/4db44211d0f44144ed8050a2d7de6c172acb78ff))
* **launcher:** add Arabic translation with right-to-left layout ([#149](https://github.com/helalaou/AeroTizen/issues/149)) ([50c87f8](https://github.com/helalaou/AeroTizen/commit/50c87f8e8961801eb9c997edaa658295884e3185))
* **launcher:** add Back to top and dock Home inputs ([#132](https://github.com/helalaou/AeroTizen/issues/132)) ([4b13b45](https://github.com/helalaou/AeroTizen/commit/4b13b457db0bf11b3c2229b29f2eb049812ff033))
* **launcher:** add custom colours and gradients ([#175](https://github.com/helalaou/AeroTizen/issues/175)) ([ff231b6](https://github.com/helalaou/AeroTizen/commit/ff231b670a11a69b52673e302810db0bd41ad395)), closes [#138](https://github.com/helalaou/AeroTizen/issues/138)
* **launcher:** add French translation ([#150](https://github.com/helalaou/AeroTizen/issues/150)) ([92eb694](https://github.com/helalaou/AeroTizen/commit/92eb6945f3fc6a17791db8f3f826eff2d03aab35))
* **launcher:** add language support ([#121](https://github.com/helalaou/AeroTizen/issues/121)) ([38729f1](https://github.com/helalaou/AeroTizen/commit/38729f1fc574469fa03e9f4e04ca8441d29b240f))
* **launcher:** add Russian translation catalogue ([#128](https://github.com/helalaou/AeroTizen/issues/128)) ([1f5aafa](https://github.com/helalaou/AeroTizen/commit/1f5aafa20145236f50700d748cdd298499c6fa91))
* **launcher:** fill in the Settings About page ([#153](https://github.com/helalaou/AeroTizen/issues/153)) ([1ca2bab](https://github.com/helalaou/AeroTizen/commit/1ca2babb502f68aa8a85b2e7521b07aa687d156a))
* **launcher:** note that the language setting only changes AeroTizen ([#156](https://github.com/helalaou/AeroTizen/issues/156)) ([1e0a5aa](https://github.com/helalaou/AeroTizen/commit/1e0a5aa2f1e42201fc9fc92999355296031a65c6))
* **launcher:** refine Home and Settings layouts ([#125](https://github.com/helalaou/AeroTizen/issues/125)) ([b8a49fb](https://github.com/helalaou/AeroTizen/commit/b8a49fba4c8141e8ca7c29188055209dcbeb4799))
* **launcher:** show available updates and release notes in Settings ([#126](https://github.com/helalaou/AeroTizen/issues/126)) ([6b50641](https://github.com/helalaou/AeroTizen/commit/6b50641b89a60fbc35e9d9c162e96b79bd6c109a))
* **launcher:** simplify app layouts and add Home scrolling ([#165](https://github.com/helalaou/AeroTizen/issues/165)) ([a6e54f8](https://github.com/helalaou/AeroTizen/commit/a6e54f8082a96f56f198918fe9192210477b7023))


### Bug Fixes

* **launcher:** correct Home scrolling and wallpaper controls ([#134](https://github.com/helalaou/AeroTizen/issues/134)) ([093c2d5](https://github.com/helalaou/AeroTizen/commit/093c2d5f341c9486ff4806608dbf9984052396cc))
* **launcher:** enable Spotify in Continue Watching ([#142](https://github.com/helalaou/AeroTizen/issues/142)) ([c2fda89](https://github.com/helalaou/AeroTizen/commit/c2fda89b41fc20293e91b058f815e7c13ce41253))
* **launcher:** refresh installed apps on return ([#157](https://github.com/helalaou/AeroTizen/issues/157)) ([3d4273b](https://github.com/helalaou/AeroTizen/commit/3d4273bc4c6128bf171c7ad73f27efe2419ac294))


### Performance Improvements

* **launcher:** render particle backgrounds with WebGL 1 ([#119](https://github.com/helalaou/AeroTizen/issues/119)) ([773c410](https://github.com/helalaou/AeroTizen/commit/773c4108f2ff3049f10649d91f4e2a9165b8cf8d))

## [2.6.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.5.0...launcher-v2.6.0) (2026-11-03)


### Features

* **diagnostics:** add CLI and TV diagnostic reports ([#78](https://github.com/helalaou/AeroTizen/issues/78)) ([5ce548b](https://github.com/helalaou/AeroTizen/commit/5ce548b3acec07a54d8c38ea38503d5d13e0dde7))
* **launcher:** offer classic and custom clock layouts ([#28](https://github.com/helalaou/AeroTizen/issues/28)) ([dd457ea](https://github.com/helalaou/AeroTizen/commit/dd457eae51838e4e8ca8f323a2338440989fd5ad))
* **launcher:** offer Square and Rectangle Home card layouts ([#34](https://github.com/helalaou/AeroTizen/issues/34)) ([91a7dbe](https://github.com/helalaou/AeroTizen/commit/91a7dbe6d0e611a4611a15203b282e84889572f2))
* **launcher:** retain recognised HDMI devices in standby ([#29](https://github.com/helalaou/AeroTizen/issues/29)) ([aee7373](https://github.com/helalaou/AeroTizen/commit/aee737386044ec479c0c975635256f38333f8fc8))
* **launcher:** unify glass settings and Home navigation ([#30](https://github.com/helalaou/AeroTizen/issues/30)) ([faacf92](https://github.com/helalaou/AeroTizen/commit/faacf92952d9bd19db4511c068f6a3d51202b0d3))


### Bug Fixes

* **launcher:** close embedded HDMI on native Home return ([#101](https://github.com/helalaou/AeroTizen/issues/101)) ([a2d86a2](https://github.com/helalaou/AeroTizen/commit/a2d86a2be939f0fc04e41ff071fb481bd10a4124))

## [2.5.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.4.0...launcher-v2.5.0) (2026-10-29)


### Features

* **launcher:** add opt-in Continue Watching ([#62](https://github.com/helalaou/AeroTizen/issues/62)) ([5314580](https://github.com/helalaou/AeroTizen/commit/5314580d943cc91a25ff41da287fbbd0646f4f00))
* **launcher:** add optional dynamic weather wallpapers ([#35](https://github.com/helalaou/AeroTizen/issues/35)) ([c4b649b](https://github.com/helalaou/AeroTizen/commit/c4b649b4fa22a43e19842f0f6d52acdfa69cc1d3))


### Bug Fixes

* **launcher:** open com.samsung.tv.store before the org.volt.apps alias ([#81](https://github.com/helalaou/AeroTizen/issues/81)) ([c1ca91f](https://github.com/helalaou/AeroTizen/commit/c1ca91f3de14dc29f80ac548ab401c8b5beebd65))
* **weather:** refresh cached forecasts missing current solar data ([#72](https://github.com/helalaou/AeroTizen/issues/72)) ([47a5911](https://github.com/helalaou/AeroTizen/commit/47a5911b15a785eee67bc886b2f6474f46aaaff4))

## [2.4.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.3.0...launcher-v2.4.0) (2026-10-27)


### Features

* **cli:** add PC-managed native Home and boot recovery ([#49](https://github.com/helalaou/AeroTizen/issues/49)) ([30343c9](https://github.com/helalaou/AeroTizen/commit/30343c9d8a77910fc8081b2f253ccb2e5d7d3857))
* **launcher:** preserve native Samsung and Cobalt handoffs ([#64](https://github.com/helalaou/AeroTizen/issues/64)) ([7be8a27](https://github.com/helalaou/AeroTizen/commit/7be8a2767d213e6f09d9e75b42d646a9a999147b))


### Bug Fixes

* **launcher:** preserve Samsung signal levels and unknown network status ([#43](https://github.com/helalaou/AeroTizen/issues/43)) ([f9baca7](https://github.com/helalaou/AeroTizen/commit/f9baca7f57586643ef778c41d7791038abe846af)), closes [#38](https://github.com/helalaou/AeroTizen/issues/38)
* recognise preloaded Apple TV ([#48](https://github.com/helalaou/AeroTizen/issues/48)) ([6edbe67](https://github.com/helalaou/AeroTizen/commit/6edbe679e74a460a03ace7cb6b754f3613cb28b5))
* **settings:** press OK to adjust the speed slider ([#57](https://github.com/helalaou/AeroTizen/issues/57)) ([5b7e5b6](https://github.com/helalaou/AeroTizen/commit/5b7e5b674c5039efa8dd6a404d64aecfb61cea8f))

## [2.3.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.2.0...launcher-v2.3.0) (2026-10-25)


### Features

* **launcher:** manage Home favourites from app tiles ([#26](https://github.com/helalaou/AeroTizen/issues/26)) ([2716815](https://github.com/helalaou/AeroTizen/commit/2716815559db61b915e53a274d58229491119708))
* **launcher:** migrate Settings to Preact and TypeScript ([#36](https://github.com/helalaou/AeroTizen/issues/36)) ([27c0919](https://github.com/helalaou/AeroTizen/commit/27c09193035955a1e39c5da71619743655ae22f4))

## [2.2.0](https://github.com/helalaou/AeroTizen/compare/launcher-v2.1.0...launcher-v2.2.0) (2026-10-23)


### Features

* release CLI and launcher independently ([#23](https://github.com/helalaou/AeroTizen/issues/23)) ([c73293b](https://github.com/helalaou/AeroTizen/commit/c73293b3ceb8a8721fa85e95adaba8136fab22ec))

## Launcher changelog

Launcher releases use `launcher-vX.Y.Z` tags. Release Please adds new entries here.
For the earlier combined release history, see [CHANGELOG.md](../CHANGELOG.md).
