# Fonts

Buddy's UI uses **TT Commons Pro** (body) and **TT Commons Pro Expanded** (headings). They are commercial fonts from TypeType and are not included in this repository.

Place your licensed web-font files here with exactly these names:

| File | Family | Weight |
| --- | --- | --- |
| `TTCommonsPro-Regular.woff2` | TT Commons Pro | 400 |
| `TTCommonsPro-Medium.woff2` | TT Commons Pro | 500 |
| `TTCommonsPro-DemiBold.woff2` | TT Commons Pro | 600 |
| `TTCommonsProExpanded-DemiBold.woff2` | TT Commons Pro Expanded | 600 |
| `TTCommonsProExpanded-Bold.woff2` | TT Commons Pro Expanded | 700 |

The faces are declared in `src/theme/tokens.ts`. If a file is missing, the browser falls back to the system sans-serif font and the build still works.

This repository is public: commit the files only if your licence allows redistributing them (a web-font licence for self-hosting). Otherwise keep them local. `.gitignore` excludes `*.woff2` in this folder by default.

JetBrains Mono (identifiers, numbers) is open source and bundled from `@fontsource/jetbrains-mono`.
