# Changelog

## [0.39.12](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.11...v0.39.12) (2026-12-30)


### Bug Fixes

* **egress:** the proof document names every class the gateway can watch ([#321](https://github.com/nimbus-agent/nimbus-vscode/issues/321)) ([4a9f685](https://github.com/nimbus-agent/nimbus-vscode/commit/4a9f6852fd5ccc8a0f308d3d305a2de7f98c44b3))
* reconnect when socketPath changes, and say when the Gateway did not start ([#323](https://github.com/nimbus-agent/nimbus-vscode/issues/323)) ([099331c](https://github.com/nimbus-agent/nimbus-vscode/commit/099331c4b977b82ea367af2705d2a9ae82d430c7))

## [0.39.11](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.10...v0.39.11) (2026-12-29)


### Bug Fixes

* **deps:** find a gateway whose socket was moved with NIMBUS_GATEWAY_SOCKET ([#319](https://github.com/nimbus-agent/nimbus-vscode/issues/319)) ([f71fbe7](https://github.com/nimbus-agent/nimbus-vscode/commit/f71fbe7d528da5bcf3acb240010021353cfb2b7b))
* **deps:** update the packages of the extension ([#316](https://github.com/nimbus-agent/nimbus-vscode/issues/316)) ([b48e9b5](https://github.com/nimbus-agent/nimbus-vscode/commit/b48e9b51febcfbbe5bfd61e387568910e6b3bfae))

## [0.39.10](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.9...v0.39.10) (2026-12-28)


### Bug Fixes

* **chat:** correct shortcut hint in empty Ask panel ([#312](https://github.com/nimbus-agent/nimbus-vscode/issues/312)) ([f718ff8](https://github.com/nimbus-agent/nimbus-vscode/commit/f718ff88019f8ea7475924e725a5b6cf89a70e39))

## [0.39.9](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.8...v0.39.9) (2026-12-28)


### Bug Fixes

* **briefs:** reports about teammates claim no more than the gateway found ([#309](https://github.com/nimbus-agent/nimbus-vscode/issues/309)) ([bb3e064](https://github.com/nimbus-agent/nimbus-vscode/commit/bb3e064590dd2ff8557e06657ed950e7df0a04c2))
* **deps:** an error in one message handler no longer cuts the connection ([#311](https://github.com/nimbus-agent/nimbus-vscode/issues/311)) ([971db98](https://github.com/nimbus-agent/nimbus-vscode/commit/971db986aca6cb377f90de2ba429755962f15b41))

## [0.39.8](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.7...v0.39.8) (2026-12-28)


### Bug Fixes

* ask deploy checks again after a sync, and keep links with a parenthesis whole ([#297](https://github.com/nimbus-agent/nimbus-vscode/issues/297)) ([49c6c4b](https://github.com/nimbus-agent/nimbus-vscode/commit/49c6c4b8d833c75f1ee3d05b1d18c320e2d17d2b))

## [0.39.7](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.6...v0.39.7) (2026-12-28)


### Bug Fixes

* ask for the fields the gateway needs when a connector is set up ([#290](https://github.com/nimbus-agent/nimbus-vscode/issues/290)) ([d624590](https://github.com/nimbus-agent/nimbus-vscode/commit/d6245901f529a2590cf1e7ec9cd3d73de99b82b9))
* hidden characters in third-party text no longer change how a report or an approval reads ([#285](https://github.com/nimbus-agent/nimbus-vscode/issues/285)) ([c2228a6](https://github.com/nimbus-agent/nimbus-vscode/commit/c2228a6e380d012f01188374f4cd29fd8b982a39))
* the service-health tab says when the security part was withheld ([#281](https://github.com/nimbus-agent/nimbus-vscode/issues/281)) ([a03529c](https://github.com/nimbus-agent/nimbus-vscode/commit/a03529c473a2909489674122a3cc0e1b34d81265))

## [0.39.6](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.5...v0.39.6) (2026-12-27)


### Bug Fixes

* text quoted from a commit can add no link to the blame hover ([#288](https://github.com/nimbus-agent/nimbus-vscode/issues/288)) ([3f8a03e](https://github.com/nimbus-agent/nimbus-vscode/commit/3f8a03e0398b39acfffda45481b7341700cc0a04))
* very long text no longer stalls the extension ([#280](https://github.com/nimbus-agent/nimbus-vscode/issues/280)) ([40df938](https://github.com/nimbus-agent/nimbus-vscode/commit/40df93832d37ba849173bb44ff96b9a479589835))

## [0.39.5](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.4...v0.39.5) (2026-12-25)


### Bug Fixes

* a paused connector can be resumed, and reports lost in a reload close ([#278](https://github.com/nimbus-agent/nimbus-vscode/issues/278)) ([a825e57](https://github.com/nimbus-agent/nimbus-vscode/commit/a825e579c4b975fb36445f9e9763cf6214b76b98))

## [0.39.4](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.3...v0.39.4) (2026-12-25)


### Bug Fixes

* **approvals:** a question stays until it is answered ([#275](https://github.com/nimbus-agent/nimbus-vscode/issues/275)) ([9c1e249](https://github.com/nimbus-agent/nimbus-vscode/commit/9c1e249c54a60db0e436f7a4917ceba5d07c2470))
* **workflows:** long runs are not reported as failed, and the send question is accurate ([#277](https://github.com/nimbus-agent/nimbus-vscode/issues/277)) ([f37410e](https://github.com/nimbus-agent/nimbus-vscode/commit/f37410e1b7ed3959d98bcd563d8a5b2fb7bc75af))

## [0.39.3](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.2...v0.39.3) (2026-12-25)


### Bug Fixes

* open reports as a rendered preview, and say VS Code in a browser is not supported ([#273](https://github.com/nimbus-agent/nimbus-vscode/issues/273)) ([60c2a9b](https://github.com/nimbus-agent/nimbus-vscode/commit/60c2a9b6037a95d7efee00727530f16f4cd04838))
* review staged changes, and keep the gateway's notes out of the commit message ([#271](https://github.com/nimbus-agent/nimbus-vscode/issues/271)) ([b75a4c0](https://github.com/nimbus-agent/nimbus-vscode/commit/b75a4c08c1f3092debba64d36a8ac168eb64c0a6))

## [0.39.2](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.1...v0.39.2) (2026-12-24)


### Bug Fixes

* say what a command did, and ask only when the answer can be used ([#269](https://github.com/nimbus-agent/nimbus-vscode/issues/269)) ([d51039d](https://github.com/nimbus-agent/nimbus-vscode/commit/d51039dc82f71d6d0c1c66d9c153dfb6d149861b))

## [0.39.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.39.0...v0.39.1) (2026-12-24)


### Bug Fixes

* **connectors:** offer only set-up connectors in the command pickers ([#267](https://github.com/nimbus-agent/nimbus-vscode/issues/267)) ([fd9dfdf](https://github.com/nimbus-agent/nimbus-vscode/commit/fd9dfdf505c36536ccee6915074a316eb2fc1b1f))

## [0.39.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.38.0...v0.39.0) (2026-12-23)


### Features

* **briefing:** offer a new morning briefing when it is ready ([#262](https://github.com/nimbus-agent/nimbus-vscode/issues/262)) ([64bd491](https://github.com/nimbus-agent/nimbus-vscode/commit/64bd4915de4ab6efd8fc46b60190a53d36170b1b))


### Bug Fixes

* **hitl:** ask for each approval in one place ([#263](https://github.com/nimbus-agent/nimbus-vscode/issues/263)) ([dbb49fb](https://github.com/nimbus-agent/nimbus-vscode/commit/dbb49fbfa0905d27209cf9c355eb2ea37898f187))

## [0.38.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.37.0...v0.38.0) (2026-12-23)


### Features

* **incidents:** show each incident of an open cascade and why it is ranked ([#259](https://github.com/nimbus-agent/nimbus-vscode/issues/259)) ([dbd244d](https://github.com/nimbus-agent/nimbus-vscode/commit/dbd244d6a3f97aed5c993b6659726caa3da8ed2e))
* **people:** search the whole index from Show Person ([#261](https://github.com/nimbus-agent/nimbus-vscode/issues/261)) ([282b801](https://github.com/nimbus-agent/nimbus-vscode/commit/282b801d7cb1c87862f052a409fca7ac31e3fcb6))

## [0.37.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.36.0...v0.37.0) (2026-12-23)


### Features

* **deps:** show a package's version history ([#257](https://github.com/nimbus-agent/nimbus-vscode/issues/257)) ([47121a2](https://github.com/nimbus-agent/nimbus-vscode/commit/47121a276863a603f5578b18e66735ed730a7290))
* **incidents:** open a listed incident-debt symbol in the editor ([#253](https://github.com/nimbus-agent/nimbus-vscode/issues/253)) ([1988e8b](https://github.com/nimbus-agent/nimbus-vscode/commit/1988e8bd4bb4cacbbf981c7252072ef523590a5b))
* **incidents:** refresh the Incidents view as the Gateway assembles records ([#256](https://github.com/nimbus-agent/nimbus-vscode/issues/256)) ([58c1367](https://github.com/nimbus-agent/nimbus-vscode/commit/58c1367c43dd03bea4bf01f13fa00dea4a3208ae))

## [0.36.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.35.0...v0.36.0) (2026-12-23)


### Features

* **compare:** say which agent gave each answer ([#251](https://github.com/nimbus-agent/nimbus-vscode/issues/251)) ([de1d093](https://github.com/nimbus-agent/nimbus-vscode/commit/de1d09306f61cd7134c623e20f32ba28aad2678c))
* **cost:** name a spike and a deploy near it in the context panel ([#252](https://github.com/nimbus-agent/nimbus-vscode/issues/252)) ([23b7fb9](https://github.com/nimbus-agent/nimbus-vscode/commit/23b7fb95eaa3c230082861cee2a34484a3c0b6ab))
* **quick-ask:** offer the ops presets on Compose files and GitLab CI pipelines ([#246](https://github.com/nimbus-agent/nimbus-vscode/issues/246)) ([cf6e103](https://github.com/nimbus-agent/nimbus-vscode/commit/cf6e1038df369b260e0efb4d1bddea3bcb924168))


### Bug Fixes

* **scripts:** make check-settings-docs require each section's type and default ([#247](https://github.com/nimbus-agent/nimbus-vscode/issues/247)) ([404f9fd](https://github.com/nimbus-agent/nimbus-vscode/commit/404f9fde616671e3be61232387fdc0b989bbf445))

## [0.35.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.34.1...v0.35.0) (2026-12-22)


### Features

* **branch:** pre-review a branch before its pull request exists ([#244](https://github.com/nimbus-agent/nimbus-vscode/issues/244)) ([082c5d2](https://github.com/nimbus-agent/nimbus-vscode/commit/082c5d2b5e0e8b78fb50bbb932df9bd43b4e46d6))
* **security:** scan just the open folder for secrets ([#243](https://github.com/nimbus-agent/nimbus-vscode/issues/243)) ([3a587a3](https://github.com/nimbus-agent/nimbus-vscode/commit/3a587a31d2254ca8a91091d6775e2acd6d92e898))

## [0.34.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.34.0...v0.34.1) (2026-12-22)


### Bug Fixes

* **briefs:** say that me_person_id works for the contribution record ([#241](https://github.com/nimbus-agent/nimbus-vscode/issues/241)) ([8133195](https://github.com/nimbus-agent/nimbus-vscode/commit/8133195bea4078a5624d41a9ec370ab0a404b86f))
* **oncall:** a second lookup no longer shows the previous Gateway's answer ([8e03c24](https://github.com/nimbus-agent/nimbus-vscode/commit/8e03c242f04738876805e5a1082b0eff5af457a8))

## [0.34.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.33.0...v0.34.0) (2026-12-22)


### Features

* **approvals:** re-read the queue when the Gateway says it changed ([#233](https://github.com/nimbus-agent/nimbus-vscode/issues/233)) ([609b4da](https://github.com/nimbus-agent/nimbus-vscode/commit/609b4dacd55f6768d5a0f487cf08ba2255015157))
* Share a Session… and record-tab remediation proposals (Gateway 12.13.0) ([#228](https://github.com/nimbus-agent/nimbus-vscode/issues/228)) ([8c537d8](https://github.com/nimbus-agent/nimbus-vscode/commit/8c537d8c875270ef0c75ae155401454c23c72a40))
* **tour:** aim the tour's code steps at the folder open here ([#232](https://github.com/nimbus-agent/nimbus-vscode/issues/232)) ([81f6775](https://github.com/nimbus-agent/nimbus-vscode/commit/81f6775b5645d07a72fefe5f84a2154f0abbac2a))


### Bug Fixes

* **ask:** keep the Attach Context picker open while the Ask panel loads ([#225](https://github.com/nimbus-agent/nimbus-vscode/issues/225)) ([2eaaef1](https://github.com/nimbus-agent/nimbus-vscode/commit/2eaaef1a8ef052799ee0a80b13ca5696b6651431))

## [0.33.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.32.0...v0.33.0) (2026-12-21)


### Features

* **codelens:** a lens on arrow-function consts ([#202](https://github.com/nimbus-agent/nimbus-vscode/issues/202)) ([432a15d](https://github.com/nimbus-agent/nimbus-vscode/commit/432a15ddc9adb48bedaff8030f1269b014b07502))
* **codelens:** Ask Nimbus lens on class fields holding a function ([#213](https://github.com/nimbus-agent/nimbus-vscode/issues/213)) ([4113f1c](https://github.com/nimbus-agent/nimbus-vscode/commit/4113f1c9fede17b6882dcda6c4c20abd1acafe5a))
* **compare:** ask several agents the same question and diff the answers ([#211](https://github.com/nimbus-agent/nimbus-vscode/issues/211)) ([d8b3715](https://github.com/nimbus-agent/nimbus-vscode/commit/d8b3715ba2d6d42065ccb943304d8878d5a7cbfe))
* **cost:** the cost of a service in the context panel ([#203](https://github.com/nimbus-agent/nimbus-vscode/issues/203)) ([f339ef4](https://github.com/nimbus-agent/nimbus-vscode/commit/f339ef4d822c5b9d03bebec056394ff789687f11))
* **extensions:** browse Nimbus extensions, read-only ([#208](https://github.com/nimbus-agent/nimbus-vscode/issues/208)) ([e28ae7f](https://github.com/nimbus-agent/nimbus-vscode/commit/e28ae7fe0aaed9084146f44bd6f953543749eff0))
* **incidents:** earlier timelines, cleared findings and the open cascade ([#204](https://github.com/nimbus-agent/nimbus-vscode/issues/204)) ([ecb8a69](https://github.com/nimbus-agent/nimbus-vscode/commit/ecb8a6977b48558e7182790a2681388393aa1cd3))
* **memory:** show what Nimbus remembers and the repeated questions ([#207](https://github.com/nimbus-agent/nimbus-vscode/issues/207)) ([266f293](https://github.com/nimbus-agent/nimbus-vscode/commit/266f29348f73a87b9b099fcb3c621239035b8aab))
* **oncall:** who is on call, by service ([#197](https://github.com/nimbus-agent/nimbus-vscode/issues/197)) ([b7ec3b5](https://github.com/nimbus-agent/nimbus-vscode/commit/b7ec3b50600f27d0e42fac8fac952f00527b161e))
* **participant:** /oncall, /standup and /excellence in [@nimbus](https://github.com/nimbus) ([#205](https://github.com/nimbus-agent/nimbus-vscode/issues/205)) ([92c4b27](https://github.com/nimbus-agent/nimbus-vscode/commit/92c4b27ad473fe727486bb693278dc90f2af943f))
* read-only workflow schedules, incident advisory status and incident debt ([#218](https://github.com/nimbus-agent/nimbus-vscode/issues/218)) ([0e6c1c1](https://github.com/nimbus-agent/nimbus-vscode/commit/0e6c1c15af7c715ed41e77c73a4bd1271933a447))
* **share:** read signed shares and verify a share file ([#209](https://github.com/nimbus-agent/nimbus-vscode/issues/209)) ([5e7c444](https://github.com/nimbus-agent/nimbus-vscode/commit/5e7c44483edf1bce9555a5279cfc4beb4652b8bd))
* **standing:** standing approvals in the Workflows view, read-only ([#206](https://github.com/nimbus-agent/nimbus-vscode/issues/206)) ([4f07ace](https://github.com/nimbus-agent/nimbus-vscode/commit/4f07ace7319349e1ad63f08aa84a93b8440ba209))
* **workflows:** open, save and delete workflows from the editor ([#210](https://github.com/nimbus-agent/nimbus-vscode/issues/210)) ([f083106](https://github.com/nimbus-agent/nimbus-vscode/commit/f0831067f6d8d5cb81877a2527d7225b7607ef11))


### Bug Fixes

* **extensions:** show quality on the Gateway's 0-100 scale ([#216](https://github.com/nimbus-agent/nimbus-vscode/issues/216)) ([b682e22](https://github.com/nimbus-agent/nimbus-vscode/commit/b682e2206376e78e2ada6307c22bcb0d8ac7daa7))
* findings of the 2026-12-21 real-editor round ([#214](https://github.com/nimbus-agent/nimbus-vscode/issues/214)) ([12676b4](https://github.com/nimbus-agent/nimbus-vscode/commit/12676b4084802c8ee601df34445663bfe53ee1aa))
* say Compare's agent choice may not apply; retire four finished specs ([#217](https://github.com/nimbus-agent/nimbus-vscode/issues/217)) ([504c29f](https://github.com/nimbus-agent/nimbus-vscode/commit/504c29feda6a58e4dc93d03dcfcc7e3c1261e0c6))
* **workflows:** show a schedule's last run status as words ([#219](https://github.com/nimbus-agent/nimbus-vscode/issues/219)) ([dcbcaf7](https://github.com/nimbus-agent/nimbus-vscode/commit/dcbcaf7e6028a24a8bcbdd4b5e06f343665b5f15))

## [0.32.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.31.0...v0.32.0) (2026-12-16)


### Features

* agent-kit hint, Open Referenced Item, streaming Quick Ask ([#179](https://github.com/nimbus-agent/nimbus-vscode/issues/179)) ([a0651e6](https://github.com/nimbus-agent/nimbus-vscode/commit/a0651e6031552ea551ed9ac67cee4723b16d6d1a))
* **approvals:** show the approvals queue, read-only ([#194](https://github.com/nimbus-agent/nimbus-vscode/issues/194)) ([8d60a4a](https://github.com/nimbus-agent/nimbus-vscode/commit/8d60a4a518cbfdce5ed36bf64135bb1c86cb3f72))
* **ask:** faster attaching — @-mentions, suggested chip, Attach on search results, drop ([#174](https://github.com/nimbus-agent/nimbus-vscode/issues/174)) ([3af0a7e](https://github.com/nimbus-agent/nimbus-vscode/commit/3af0a7e5ddd48beaf2c300046d3eec95a77d22dd))
* **audit:** trust you can see — live ledger, approvals, tool calls, audit chain, index health ([#178](https://github.com/nimbus-agent/nimbus-vscode/issues/178)) ([eaaa99c](https://github.com/nimbus-agent/nimbus-vscode/commit/eaaa99ce5490a7b56eb7c8206b6412479b4671af))
* **branch:** deploy risk, pre-review, and IaC drift ([#185](https://github.com/nimbus-agent/nimbus-vscode/issues/185)) ([3009aad](https://github.com/nimbus-agent/nimbus-vscode/commit/3009aad74cb9132c9d3c0e5d0c8d1eb751767712))
* **branch:** draft state, handled marks that never miss a reply, unsaved-edit drift note ([#170](https://github.com/nimbus-agent/nimbus-vscode/issues/170)) ([205d956](https://github.com/nimbus-agent/nimbus-vscode/commit/205d956d998371045ca35081974cdccaab9e109e))
* **briefs:** decisions, glossary, changelog, and feature flags in code ([#183](https://github.com/nimbus-agent/nimbus-vscode/issues/183)) ([a8d4808](https://github.com/nimbus-agent/nimbus-vscode/commit/a8d48089bee51afaef5a74d02f4400b191f405b7))
* **briefs:** your standup, your contribution record, and your services ([#189](https://github.com/nimbus-agent/nimbus-vscode/issues/189)) ([117b401](https://github.com/nimbus-agent/nimbus-vscode/commit/117b40132990f10209946a2eb730a5d1abceb01d))
* **codelens:** Ask Nimbus lens above each function ([#173](https://github.com/nimbus-agent/nimbus-vscode/issues/173)) ([f2e2e1b](https://github.com/nimbus-agent/nimbus-vscode/commit/f2e2e1be067460795edc3a8bc493ee8c72133d91))
* **incidents:** the Incidents view and the on-call brief ([#188](https://github.com/nimbus-agent/nimbus-vscode/issues/188)) ([e2cb27d](https://github.com/nimbus-agent/nimbus-vscode/commit/e2cb27de2714f31c76d63fe675be45bae7767d85))
* **index:** filter the Index view and page it with Load more ([#176](https://github.com/nimbus-agent/nimbus-vscode/issues/176)) ([0a75e47](https://github.com/nimbus-agent/nimbus-vscode/commit/0a75e476a359f583860718c582e4405b9132a89b))
* **oncall:** who is on call, and the shift handoff ([#187](https://github.com/nimbus-agent/nimbus-vscode/issues/187)) ([b374547](https://github.com/nimbus-agent/nimbus-vscode/commit/b374547abbaccbff48a236f8443c6fbd707dd726))
* **people:** the morning briefing, a tour, and the people card ([#190](https://github.com/nimbus-agent/nimbus-vscode/issues/190)) ([81422be](https://github.com/nimbus-agent/nimbus-vscode/commit/81422be9d4f552189de190fdbae0929f61839ea3))
* pre-mortem and the index secret scan ([#186](https://github.com/nimbus-agent/nimbus-vscode/issues/186)) ([b7e4762](https://github.com/nimbus-agent/nimbus-vscode/commit/b7e4762de64a33b6c3a8414b1f82f7356a875204))
* **quick-ask:** replies as a diff — edit presets and Show as diff ([#172](https://github.com/nimbus-agent/nimbus-vscode/issues/172)) ([0a66432](https://github.com/nimbus-agent/nimbus-vscode/commit/0a66432e3180420647bd03fdd72d2fae6bcbfe9a))
* **search:** preview, filters, saved searches and history ([#175](https://github.com/nimbus-agent/nimbus-vscode/issues/175)) ([ecf83be](https://github.com/nimbus-agent/nimbus-vscode/commit/ecf83befc0e165c5c99e176392a67dc76b63c1bf))
* **services:** file → service → owner, the deploy check, and Who owns this? ([#184](https://github.com/nimbus-agent/nimbus-vscode/issues/184)) ([49d9b76](https://github.com/nimbus-agent/nimbus-vscode/commit/49d9b761166698b25ff11035c6ea15df979517bd))
* **sessions:** name, pin, search, export and clear sessions ([#177](https://github.com/nimbus-agent/nimbus-vscode/issues/177)) ([a86de59](https://github.com/nimbus-agent/nimbus-vscode/commit/a86de59f92a25612df639b95492e65c1319ea61d))


### Bug Fixes

* **branch:** never show a reviewer's address on threads, the card or the review actions ([#191](https://github.com/nimbus-agent/nimbus-vscode/issues/191)) ([3115469](https://github.com/nimbus-agent/nimbus-vscode/commit/3115469739c2fb3545ad956adcde246e04f15aff))
* F5 round for Phases 5-8 (egress read size, service section, flag names, related rows, tab names) ([#192](https://github.com/nimbus-agent/nimbus-vscode/issues/192)) ([39c2be9](https://github.com/nimbus-agent/nimbus-vscode/commit/39c2be958ab32e3e26fd1130f5672b906f811f45))
* F5-round fixes for sessions, the Egress view, references, mentions and Related rows ([#180](https://github.com/nimbus-agent/nimbus-vscode/issues/180)) ([035b678](https://github.com/nimbus-agent/nimbus-vscode/commit/035b6784d9aa23d2e9c778978c74e608af429892))

## [0.31.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.30.0...v0.31.0) (2026-12-11)


### Features

* **context:** History, Related and Sources rows act ([#164](https://github.com/nimbus-agent/nimbus-vscode/issues/164)) ([8d07858](https://github.com/nimbus-agent/nimbus-vscode/commit/8d07858f519bd9efb38a1e06e589eb8ae3933f6e))

## [0.30.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.29.0...v0.30.0) (2026-12-10)


### Features

* **scm:** Draft Pull Request Description ([#162](https://github.com/nimbus-agent/nimbus-vscode/issues/162)) ([64bf10e](https://github.com/nimbus-agent/nimbus-vscode/commit/64bf10e8671309e5407395b048890f69c4b632a2))


### Bug Fixes

* **scm:** preselect origin's main for a fork-remote branch; retire PR-description spec ([#163](https://github.com/nimbus-agent/nimbus-vscode/issues/163)) ([e30441f](https://github.com/nimbus-agent/nimbus-vscode/commit/e30441f9e3a6d16ad2c2e849274450aa36d7f074))
* **scm:** say why Review Changes did nothing when only untracked files changed ([#160](https://github.com/nimbus-agent/nimbus-vscode/issues/160)) ([d1138fe](https://github.com/nimbus-agent/nimbus-vscode/commit/d1138feeb55d90b9c0cb063ecc97b1e04301d183))

## [0.29.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.28.1...v0.29.0) (2026-12-09)


### Features

* **context:** context-panel rows that act, and a Your-branch row ([#159](https://github.com/nimbus-agent/nimbus-vscode/issues/159)) ([4fdb086](https://github.com/nimbus-agent/nimbus-vscode/commit/4fdb086ef9990668ea68e82c18bcd79b1fe07443))


### Bug Fixes

* **branch:** name a binary file as binary, and drop a running build's state from its title ([#157](https://github.com/nimbus-agent/nimbus-vscode/issues/157)) ([ff6b514](https://github.com/nimbus-agent/nimbus-vscode/commit/ff6b5142feb781b239c721660fbb902c7226fc6b))

## [0.28.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.28.0...v0.28.1) (2026-12-08)


### Bug Fixes

* **branch:** keep the Comments group open across a handled mark, and tidy three labels ([#152](https://github.com/nimbus-agent/nimbus-vscode/issues/152)) ([df7b263](https://github.com/nimbus-agent/nimbus-vscode/commit/df7b263b981cf1ea82f69c7494c1ad5bde652057))
* **connection:** wait two minutes for a Gateway request, not 30 seconds ([#153](https://github.com/nimbus-agent/nimbus-vscode/issues/153)) ([9e1dc0d](https://github.com/nimbus-agent/nimbus-vscode/commit/9e1dc0d2b9d834dd2101857eb1cb49d6525d30a2))

## [0.28.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.27.0...v0.28.0) (2026-12-08)


### Features

* **branch:** Suggest a fix and Draft reply on review threads ([#150](https://github.com/nimbus-agent/nimbus-vscode/issues/150)) ([99b688e](https://github.com/nimbus-agent/nimbus-vscode/commit/99b688e253dbcb5d5ba18442775a7d8888d014cd))

## [0.27.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.26.0...v0.27.0) (2026-12-07)


### Features

* **branch:** walk review comments from the editor ([#146](https://github.com/nimbus-agent/nimbus-vscode/issues/146)) ([6a3a1a7](https://github.com/nimbus-agent/nimbus-vscode/commit/6a3a1a71cc6dee1d6e41873c3e1e1b32fa7ecb80))


### Bug Fixes

* **branch:** read a push's CI build across its runs, and group bots' comments ([#149](https://github.com/nimbus-agent/nimbus-vscode/issues/149)) ([909cd9f](https://github.com/nimbus-agent/nimbus-vscode/commit/909cd9f9b68192a8c43a1cbd9851721cbdf933c1))

## [0.26.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.25.0...v0.26.0) (2026-12-06)


### Features

* Your branch view — the branch's PR, review comments and CI state ([#144](https://github.com/nimbus-agent/nimbus-vscode/issues/144)) ([5538e72](https://github.com/nimbus-agent/nimbus-vscode/commit/5538e72f905c00c971a0bd57c000c49a221d3de5))

## [0.25.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.24.1...v0.25.0) (2026-12-06)


### Features

* declare the connection as an editor (@nimbus-dev/client 0.24.0) ([#141](https://github.com/nimbus-agent/nimbus-vscode/issues/141)) ([93692f2](https://github.com/nimbus-agent/nimbus-vscode/commit/93692f2a1116250ef6387bfc6548e8402d79d0c4))

## [0.24.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.24.0...v0.24.1) (2026-12-03)


### Bug Fixes

* take @nimbus-dev/client 0.20 so connectorAuth proves the gateway first ([#139](https://github.com/nimbus-agent/nimbus-vscode/issues/139)) ([297a82c](https://github.com/nimbus-agent/nimbus-vscode/commit/297a82ceb080c1535476f29786ed39b75b9ca01d))

## [0.24.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.23.0...v0.24.0) (2026-11-16)


### Features

* ask the owner to type the confirm text for a type-to-confirm approval, and report who answered ([#131](https://github.com/nimbus-agent/nimbus-vscode/issues/131)) ([eead1fa](https://github.com/nimbus-agent/nimbus-vscode/commit/eead1fa5eba2c5aef1045c3993c5caff5417497b))

## [0.23.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.22.0...v0.23.0) (2026-10-04)


### Features

* **chat:** show the gateway retrieval disclosure with citations ([#127](https://github.com/nimbus-agent/nimbus-vscode/issues/127)) ([a2e59eb](https://github.com/nimbus-agent/nimbus-vscode/commit/a2e59ebeaf3699d4017e587247ccd6d1f5de0ba8))


### Bug Fixes

* **deps:** update dependencies to latest and retire Dependabot ([#129](https://github.com/nimbus-agent/nimbus-vscode/issues/129)) ([be9829c](https://github.com/nimbus-agent/nimbus-vscode/commit/be9829c47b8c4510b130e277688ba4a20c54a8de))

## [0.22.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.21.1...v0.22.0) (2026-09-01)


### Features

* **connectors:** tell never-configured services apart from broken ones ([#121](https://github.com/nimbus-agent/nimbus-vscode/issues/121)) ([3b184d8](https://github.com/nimbus-agent/nimbus-vscode/commit/3b184d8037c12485c630229af80bb9b677038d67))

## [0.21.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.21.0...v0.21.1) (2026-08-25)


### Bug Fixes

* **connectors:** denial detection was quadratic in the message length ([#119](https://github.com/nimbus-agent/nimbus-vscode/issues/119)) ([8e08d30](https://github.com/nimbus-agent/nimbus-vscode/commit/8e08d30181dd56bce609bea3852b61523adf3ad7))

## [0.21.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.20.0...v0.21.0) (2026-08-19)


### Features

* **chat:** attach files, selections and index items to an Ask turn ([#117](https://github.com/nimbus-agent/nimbus-vscode/issues/117)) ([77eb883](https://github.com/nimbus-agent/nimbus-vscode/commit/77eb883ce82a95dd87595ad3a6e5cc3e8d10aa7c))

## [0.20.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.19.0...v0.20.0) (2026-08-19)


### Features

* **connectors:** manage connectors and index health from the editor ([#115](https://github.com/nimbus-agent/nimbus-vscode/issues/115)) ([4ffe94e](https://github.com/nimbus-agent/nimbus-vscode/commit/4ffe94eb56e5f0d2d5c8a6d804b4b93d6952a3cd))

## [0.19.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.18.0...v0.19.0) (2026-08-18)


### Features

* **context:** add nimbus.context.enabled and fix four real-editor findings ([#113](https://github.com/nimbus-agent/nimbus-vscode/issues/113)) ([a13823e](https://github.com/nimbus-agent/nimbus-vscode/commit/a13823e6ff0e581f07ac7a3c884862b0b2032127))

## [0.18.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.17.2...v0.18.0) (2026-08-17)


### Features

* **context:** blame and related neighbours in the context panel ([#112](https://github.com/nimbus-agent/nimbus-vscode/issues/112)) ([5684096](https://github.com/nimbus-agent/nimbus-vscode/commit/56840967350812e69830fa808ad37fa58034197e))
* **context:** offer the agents that fit what is on screen ([#109](https://github.com/nimbus-agent/nimbus-vscode/issues/109)) ([776599f](https://github.com/nimbus-agent/nimbus-vscode/commit/776599f383e1b4aed1b4d44f8b4de5ba750732fa))

## [0.17.2](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.17.1...v0.17.2) (2026-08-16)


### Bug Fixes

* **chat:** resolve the Gateway client per call so reconnect does not strand it ([#103](https://github.com/nimbus-agent/nimbus-vscode/issues/103)) ([e7936f0](https://github.com/nimbus-agent/nimbus-vscode/commit/e7936f0a0f79dbcc38ee7e13956b71e31135e87d))
* **diagnostics:** remove a latent quadratic regex, and clear the Sonar backlog ([#105](https://github.com/nimbus-agent/nimbus-vscode/issues/105)) ([8d5ec5a](https://github.com/nimbus-agent/nimbus-vscode/commit/8d5ec5a0f012a14e85a1448bb46505a094466edd))

## [0.17.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.17.0...v0.17.1) (2026-08-13)


### Bug Fixes

* **workflows:** forward the cancellation token, not the progress reporter ([#100](https://github.com/nimbus-agent/nimbus-vscode/issues/100)) ([be5156c](https://github.com/nimbus-agent/nimbus-vscode/commit/be5156c12ea24ee4d2c273fde067843350f7d8cf))

## [0.17.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.16.0...v0.17.0) (2026-08-13)


### Features

* **diagnostics:** offer explain, fix and prior-occurrences on the lightbulb ([#98](https://github.com/nimbus-agent/nimbus-vscode/issues/98)) ([aebe5c9](https://github.com/nimbus-agent/nimbus-vscode/commit/aebe5c9894d611c67e3ff2c3d955236995568147))

## [0.16.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.15.0...v0.16.0) (2026-08-13)


### Features

* **sidebar:** add a read-only Workflows view ([#95](https://github.com/nimbus-agent/nimbus-vscode/issues/95)) ([c47aa7f](https://github.com/nimbus-agent/nimbus-vscode/commit/c47aa7fe9799a07b5ca0b7978dc99451e75c58ae))
* **workflows:** run and cancel a workflow from the editor ([#96](https://github.com/nimbus-agent/nimbus-vscode/issues/96)) ([ad94c1a](https://github.com/nimbus-agent/nimbus-vscode/commit/ad94c1a12837c688908eaca0dea2e1cf71d0f2d8))

## [0.15.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.14.0...v0.15.0) (2026-08-12)


### Features

* **briefs:** reach the last two briefs, and route every agent call through one seam ([#91](https://github.com/nimbus-agent/nimbus-vscode/issues/91)) ([63956e5](https://github.com/nimbus-agent/nimbus-vscode/commit/63956e5197267c676264c40d1f63d62bdb3df2f8))

## [0.14.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.13.0...v0.14.0) (2026-08-11)


### Features

* render per-class egress coverage instead of the removed tier scalar ([#89](https://github.com/nimbus-agent/nimbus-vscode/issues/89)) ([36f76d5](https://github.com/nimbus-agent/nimbus-vscode/commit/36f76d520b8226bbc79c9609113a383db43a1011))

## [0.13.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.12.1...v0.13.0) (2026-08-10)


### Features

* **briefs:** blame, PR and ticket on hover, with a link into the full Why brief ([#87](https://github.com/nimbus-agent/nimbus-vscode/issues/87)) ([b6ffec1](https://github.com/nimbus-agent/nimbus-vscode/commit/b6ffec1b9bfc7cdef83a7ad4272bcd3b68afac84))
* **briefs:** surface the built-in briefs where the editor already has context ([#84](https://github.com/nimbus-agent/nimbus-vscode/issues/84)) ([620c119](https://github.com/nimbus-agent/nimbus-vscode/commit/620c11913be62bd6fbb5a658433057b43bb7a70c))


### Bug Fixes

* recover from a Gateway restart, and close the URI-truncation bug class ([#86](https://github.com/nimbus-agent/nimbus-vscode/issues/86)) ([80b2934](https://github.com/nimbus-agent/nimbus-vscode/commit/80b293420e4df8f93e3fbedc90ad297336478005))

## [0.12.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.12.0...v0.12.1) (2026-08-01)


### Bug Fixes

* clear the 7 open SonarCloud code smells in the egress preview gate ([#70](https://github.com/nimbus-agent/nimbus-vscode/issues/70)) ([66bfe20](https://github.com/nimbus-agent/nimbus-vscode/commit/66bfe204e3d5eedbe48b0df853c7457548523455))

## [0.12.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.11.0...v0.12.0) (2026-08-01)


### Features

* **egress:** preview what leaves — a pre-flight gate on every agent-bound path ([#67](https://github.com/nimbus-agent/nimbus-vscode/issues/67)) ([690cb38](https://github.com/nimbus-agent/nimbus-vscode/commit/690cb38b7663d647cc30d3c5b1b78d4cc69710e8))

## [0.11.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.10.0...v0.11.0) (2026-07-29)


### Features

* **ci:** tell an expiring publish token apart from a dead one ([#64](https://github.com/nimbus-agent/nimbus-vscode/issues/64)) ([1a93ed4](https://github.com/nimbus-agent/nimbus-vscode/commit/1a93ed4ae7c76bfa88f1e064d8d09ee97baaf307))

## [0.10.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.9.0...v0.10.0) (2026-07-24)


### Features

* **marketplace:** re-cut the listing for the on-call/incident ICP + ROADMAP + why-lens tease ([#55](https://github.com/nimbus-agent/nimbus-vscode/issues/55)) ([aaab5a8](https://github.com/nimbus-agent/nimbus-vscode/commit/aaab5a8cabc537fbc282c6ced1abe6f0a6289970))


### Bug Fixes

* **sonar:** clear 17 code smells across egress, participant, ops-commands, presets ([#53](https://github.com/nimbus-agent/nimbus-vscode/issues/53)) ([43deff7](https://github.com/nimbus-agent/nimbus-vscode/commit/43deff7c779620109ad503afa24476aac96df879))

## [0.9.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.8.0...v0.9.0) (2026-07-23)


### Features

* egress receipts — delta footer, HTML proof, commit trailer, proof of denial (Stage 2c) ([#50](https://github.com/nimbus-agent/nimbus-vscode/issues/50)) ([7d6c715](https://github.com/nimbus-agent/nimbus-vscode/commit/7d6c715fb32da1606fe8a2e5324e990939edd3e7))

## [0.8.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.7.0...v0.8.0) (2026-07-23)


### Features

* ops slash-command vocabulary + infra quick-ask presets (Stage 2b) ([#49](https://github.com/nimbus-agent/nimbus-vscode/issues/49)) ([475d24b](https://github.com/nimbus-agent/nimbus-vscode/commit/475d24b01e6ea0037c9d6745d53dcfe1da73b221))

## [0.7.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.6.2...v0.7.0) (2026-07-23)


### Features

* consume the Stage 1 client surface (client ^0.11.0) ([#45](https://github.com/nimbus-agent/nimbus-vscode/issues/45)) ([7717246](https://github.com/nimbus-agent/nimbus-vscode/commit/77172462975cf5febfbc742939748352fde1640f))
* Restricted-Mode support, extensionKind, and native welcome views (Stage 2e-core) ([#46](https://github.com/nimbus-agent/nimbus-vscode/issues/46)) ([dd9731e](https://github.com/nimbus-agent/nimbus-vscode/commit/dd9731e5731d2df0c6297f3f28bad9b172b52ee5))
* register nimbus_search + nimbus_ask as Language Model tools (Stage 2d) ([#47](https://github.com/nimbus-agent/nimbus-vscode/issues/47)) ([db0b42f](https://github.com/nimbus-agent/nimbus-vscode/commit/db0b42fefd83802c986a61f68c43420202d6644d))

## [0.6.2](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.6.1...v0.6.2) (2026-07-22)


### Bug Fixes

* clear the SonarCloud board (11) + close [#37](https://github.com/nimbus-agent/nimbus-vscode/issues/37) and [#19](https://github.com/nimbus-agent/nimbus-vscode/issues/19) ([#43](https://github.com/nimbus-agent/nimbus-vscode/issues/43)) ([2a1d20f](https://github.com/nimbus-agent/nimbus-vscode/commit/2a1d20f6cf890bf89150aec720c59fa69a7d0cb1))

## [0.6.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.6.0...v0.6.1) (2026-07-22)


### Bug Fixes

* Index view shows item types and sorts by time ([#40](https://github.com/nimbus-agent/nimbus-vscode/issues/40)) ([f881e8c](https://github.com/nimbus-agent/nimbus-vscode/commit/f881e8c5a2c8c15b9be6f388397d13c9e4375581))

## [0.6.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.5.1...v0.6.0) (2026-07-21)


### Features

* **scm:** dev-workflow trio — commit message, review changes, generate tests/docs ([#38](https://github.com/nimbus-agent/nimbus-vscode/issues/38)) ([1376474](https://github.com/nimbus-agent/nimbus-vscode/commit/1376474fafcf33fd7d92f182d0d9bfc005bd8aad))

## [0.5.1](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.5.0...v0.5.1) (2026-07-20)


### Bug Fixes

* redact and clamp ask-about-selection, and stop shipping repo internals ([#31](https://github.com/nimbus-agent/nimbus-vscode/issues/31)) ([935c7e0](https://github.com/nimbus-agent/nimbus-vscode/commit/935c7e0eb299975e2fbff8fc0ccc102bb7770fed))

## [0.5.0](https://github.com/nimbus-agent/nimbus-vscode/compare/v0.4.0...v0.5.0) (2026-07-18)


### Features

* **chat:** native [@nimbus](https://github.com/nimbus) VS Code Chat participant ([#28](https://github.com/nimbus-agent/nimbus-vscode/issues/28)) ([a9669e6](https://github.com/nimbus-agent/nimbus-vscode/commit/a9669e652ab74f71ffe9dc491fd3c2814fd2df1b))

## 0.4.0 — 2026-07-18

- **Get Started walkthrough** — a first-run walkthrough (`Nimbus: Open Walkthrough`,
  also on the Welcome page) that guides you through connecting the Gateway and
  trying Ask, Search, and Quick Ask, then points at the sidebar and egress ledger.
  The "Connect the Gateway" step checks itself off on a real connection.
- **Fix: the chat panel now renders in current VS Code.** The webview dropped
  every extension→webview message (blank panel) because its message guard required
  `ev.source === window.parent`, but VS Code's MessageChannel transport delivers
  host messages with a different source. It now trusts the non-spoofable
  `vscode-webview://` origin instead.
- **Ask surfaces failures instead of failing silently** — when the Gateway can't
  answer (e.g. no LLM provider configured / invalid API key), the panel now shows a
  clear, actionable message rather than nothing (a thrown stream error or an
  empty completion used to leave a blank turn).
- **Fix: broken install-guide link** (`nimbus-agent.dev/install` → `…/user-guide/install/`).

## 0.3.0 — 2026-07-17

- **Egress status-bar badge** — a status-bar item (shown while connected, on by
  default) shows the egress-ledger row count plus a ledger-live ✓ (the head was read successfully —
  not a cryptographic verify; run `Nimbus: Verify Egress Ledger` for that).
  Clicking it opens the Egress view. Polls `egressHead` on the
  `nimbus.statusBarPollMs` cadence; toggle with `nimbus.egress.showStatusBarBadge`.
- **Stop a streaming Ask** — the chat panel's Stop button now finalizes the
  partial reply, marks the turn `⏹ Stopped`, and returns the controls to idle;
  the in-flight generation is cancelled on the Gateway via `cancelStream`.
- **Connection troubleshooter** (`Nimbus: Troubleshoot Connection`) — a
  state-aware modal that explains why you're disconnected and offers one-click
  fixes (start the Gateway, reconnect, open logs, or edit the socket path), with
  platform-specific guidance for socket-permission errors. No RPC.
- **Find related** — pivot from a selection (`Nimbus: Find Related`) or an Index
  sidebar item to the ranked local knowledge around it via `searchRanked`,
  excluding the item itself.
- **Quick Ask** (`Nimbus: Quick Ask…`) — a one-shot editor quick-ask: ask about
  the selection (or the whole file when nothing is selected) and get the reply in
  a read-only markdown tab, without opening the chat panel. Backed by
  `agentInvoke`; the file path is reduced to its basename so the absolute local
  path is not sent to the agent or the egress ledger.
- **Quick Ask presets** — the `Nimbus: Quick Ask…` command now opens a picker of
  preset actions (**Explain**, **Fix**, **Review**, **Docstring**) plus a
  **Custom question…** row. Picking a preset pre-fills the input box with its
  prompt, editable before sending. Presets are configurable via
  `nimbus.quickAsk.presets` (a non-empty list replaces the defaults).
- **Search** — the result limit is now configurable via `nimbus.search.limit`
  (default 50, clamped 1–500), and results the Gateway reports as having
  duplicates show a `(+N duplicates)` badge.
- **Nimbus activity-bar sidebar** with live, connection-aware tree views:
  - **Audit** — recent audit-log entries; click one to open its read-only detail.
  - **Sessions** — session history browser with chat resume.
  - **Index** — the local Nimbus index, with open-source and Ask actions.
  - **Agents** — configured agents, with an open-agent-chat action.
  - **Egress** — the egress ledger (destination.method + relative time, icon by
    result status); click a row for its read-only detail. Adds two commands:
    `Nimbus: Verify Egress Ledger` (hash-chain integrity check) and
    `Nimbus: Prove Egress Window` (saves a signed proof artifact for a chosen
    time window). Backed by the egress RPCs in `@nimbus-dev/client@0.4.0`.
- **Search** now queries the local index for real via the Gateway's ranked
  search (semantic + keyword), updating results live as you type; picking a
  result opens its source when it has one (otherwise a notice is shown), and
  **Search Selection** seeds the query with the selected text.
- Status-bar quick menu for common Nimbus actions.

## 0.2.0

- Extracted into its own repository (`nimbus-agent/nimbus-vscode`); consumes
  `@nimbus-dev/client` from npm and releases independently of the Gateway.
- Removed the non-functional `Nimbus: Run Workflow` command (it only pointed
  users at the terminal). A real workflow UI is tracked as future work.

## 0.1.x (in-monorepo releases)

- `Nimbus: Ask` — streaming chat in a persistent side panel.
- `Nimbus: Search` — Quick Pick over the local Nimbus index.
- `Nimbus: Ask About Selection` / `Nimbus: Search Selection` — editor
  right-click commands with selection context.
- Status bar: connection state + HITL pending count.
- Context-sensitive HITL: inline in chat when visible+focused; non-modal toast
  otherwise (modal opt-in via `nimbus.hitlAlwaysModal`).
- Theme-synced Webview (Dark, Light, High Contrast).
- Gateway-backed transcript rehydration via `engine.getSessionTranscript`.
