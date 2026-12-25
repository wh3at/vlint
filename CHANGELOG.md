# Changelog

## [2.0.1](https://github.com/wh3at/vlint/compare/v2.0.0...v2.0.1) (2026-12-25)


### Bug Fixes

* ルール測定中に追加フォントの読み込みが始まったら完了後に再測定する ([#99](https://github.com/wh3at/vlint/issues/99)) ([72aa880](https://github.com/wh3at/vlint/commit/72aa8808c5a1c4447a6bfa78bb38a4b35ab1e8e8))

## [2.0.0](https://github.com/wh3at/vlint/compare/v1.2.0...v2.0.0) (2026-12-21)


### ⚠ BREAKING CHANGES

* Read `failure.failedFonts` instead of `failure.measurement.failedFonts` in JSON and full reports.

### Bug Fixes

* preserve browser errors and move failedFonts to the failure root ([#96](https://github.com/wh3at/vlint/issues/96)) ([d4fac47](https://github.com/wh3at/vlint/commit/d4fac47bede96d9ca4833d07254973d355fb2457))

## [1.2.0](https://github.com/wh3at/vlint/compare/v1.1.2...v1.2.0) (2026-12-20)


### Features

* report when and why rule readiness checks fail ([#93](https://github.com/wh3at/vlint/issues/93)) ([444ed18](https://github.com/wh3at/vlint/commit/444ed18f6aa60589eaf1f3c2e83946abaa8a22d2))

## [1.1.2](https://github.com/wh3at/vlint/compare/v1.1.1...v1.1.2) (2026-12-20)


### Bug Fixes

* distinguish browser response timeouts from initial font loading delays ([#90](https://github.com/wh3at/vlint/issues/90)) ([af1ae40](https://github.com/wh3at/vlint/commit/af1ae400a5636e367b2ac700c9e3968d9e565dd4))

## [1.1.1](https://github.com/wh3at/vlint/compare/v1.1.0...v1.1.1) (2026-12-01)


### Bug Fixes

* install browser OS dependencies only when necessary ([#87](https://github.com/wh3at/vlint/issues/87)) ([b110600](https://github.com/wh3at/vlint/commit/b1106006ab512af941794d6b6078c4556f5f618e))

## [1.1.0](https://github.com/wh3at/vlint/compare/v1.0.3...v1.1.0) (2026-11-29)


### Features

* expose custom rule schema in CLI help ([#85](https://github.com/wh3at/vlint/issues/85)) ([0cfdae2](https://github.com/wh3at/vlint/commit/0cfdae2459af36d7ad8d84521dfbed1bf38874d7)), closes [#82](https://github.com/wh3at/vlint/issues/82)

## [1.0.3](https://github.com/wh3at/vlint/compare/v1.0.2...v1.0.3) (2026-11-29)


### Bug Fixes

* reject unsupported custom rule schema keywords ([#83](https://github.com/wh3at/vlint/issues/83)) ([9c0f2ca](https://github.com/wh3at/vlint/commit/9c0f2ca75840e5ce6addd403c39bc0d1d7a14453))

## [1.0.2](https://github.com/wh3at/vlint/compare/v1.0.1...v1.0.2) (2026-11-29)


### Bug Fixes

* clear subprocess deadlines after checks ([#79](https://github.com/wh3at/vlint/issues/79)) ([c010954](https://github.com/wh3at/vlint/commit/c0109542d17659678ed0fe685e5958cdd012cd2f))
* update managed browsers with Playwright 1.65.1 ([#80](https://github.com/wh3at/vlint/issues/80)) ([7e63d40](https://github.com/wh3at/vlint/commit/7e63d40671e482f0bc70494a665292de70dd3978))

## [1.0.1](https://github.com/wh3at/vlint/compare/v1.0.0...v1.0.1) (2026-11-06)


### Bug Fixes

* bound entire font readiness preparation ([#70](https://github.com/wh3at/vlint/issues/70)) ([#73](https://github.com/wh3at/vlint/issues/73)) ([c5a1561](https://github.com/wh3at/vlint/commit/c5a1561ba101fe4e19aca4b8bfa5c4ffc202ecc5))

## [1.0.0](https://github.com/wh3at/vlint/compare/v0.10.0...v1.0.0) (2026-10-18)


### ⚠ BREAKING CHANGES

* add explicit inspection environments and managed three-engine checks ([#68](https://github.com/wh3at/vlint/issues/68))

### Features

* add explicit inspection environments and managed three-engine checks ([#68](https://github.com/wh3at/vlint/issues/68)) ([95adb74](https://github.com/wh3at/vlint/commit/95adb74894778dedc76e02a7d4bb51475f32f677))

## [0.10.0](https://github.com/wh3at/vlint/compare/v0.9.0...v0.10.0) (2026-10-15)


### Features

* inspect single-leaf tspan text for SVG clipping ([#53](https://github.com/wh3at/vlint/issues/53)) ([2cbe9af](https://github.com/wh3at/vlint/commit/2cbe9afbfd8e2ded88d9fd3dc6cf6832b50becfe))

## [0.9.0](https://github.com/wh3at/vlint/compare/v0.8.2...v0.9.0) (2026-10-15)


### Features

* detect SVG text clipping with Canvas ink bounds ([#50](https://github.com/wh3at/vlint/issues/50)) ([2020b0c](https://github.com/wh3at/vlint/commit/2020b0cfb4d810859a6bf88eb4d414d5acf17d2a))

## [0.8.2](https://github.com/wh3at/vlint/compare/v0.8.1...v0.8.2) (2026-09-30)


### Bug Fixes

* ルール計測のURL・フォント・ready確認を開始時と終了時に統一する ([#38](https://github.com/wh3at/vlint/issues/38)) ([8d1c888](https://github.com/wh3at/vlint/commit/8d1c8885f9100144ba78e82608ca98afa4aecb31))

## [0.8.1](https://github.com/wh3at/vlint/compare/v0.8.0...v0.8.1) (2026-09-29)


### Bug Fixes

* preserve same-URL history updates during checks ([#30](https://github.com/wh3at/vlint/issues/30)) ([e038423](https://github.com/wh3at/vlint/commit/e0384231ad1014f50940e797a25042afdb4e28eb))
