# Documentation

## Using it

- [How it works](https://slalom.apturo.app/timing.html) and [Get started](https://slalom.apturo.app/setup.html), on the website: the short version, with pictures
- [The slalom app](../apps/slalom/README.md): canoe slalom races, from entries to results
- [Its pages](../apps/slalom-web/README.md): the run sheet, judges' phones, results and the live board
- [Timing a race with the race sheet and Excel](excel.md): any sport, for organisers and timekeepers
- [Apturo Uploader](../apps/uploader-desktop/README.md): the Mac and Windows app beside each Timy
- [The command-line uploader](../apps/uploader/README.md): for a Raspberry Pi or a server
- [Apturo Uploader for iPhone](../apps/uploader-ios/README.md): time a club race with iPhones instead of a Timy
- [Apturo Uploader for Android](../apps/uploader-android/README.md): the same for Android phones
- [The ledger console](../apps/ledger-console/README.md): everything the race sheet and console can do
- [AI assistants for the race sheet (MCP)](mcp.md): start lists and times from Claude and other assistants
- [AI assistants for slalom races (MCP)](slalom-assistants.md): setting up races, results and filling finals

## Running a ledger

- [The ledger](../apps/ledger/README.md): settings and the full API
- [Running a ledger on the internet](deploy.md): HTTPS, email, backups and updates
- [Running the slalom app](../apps/slalom/README.md#running-it) beside it
- [Apturo's own hosting](../infra/README.md), on AWS

## Understanding and building

- [How Apturo Timing fits together](overview.md): the parts, the sport-agnostic ledger, and timing programs
- [Building a timing program for your sport](timing-programs.md): reading the ledger, and connecting new kinds of timer
- [Design](design.md): the original design, including the site agent still to come, and the hardware protocol notes
- [Hardware notes](hardware/README.md): what's been confirmed about real timers and displays

## Plans

Each larger piece of work starts as a plan, agreed before it's built. They record what was decided and why.

- [Security: local mode and network mode](security-plan.md)
- [One shared ledger for everyone](network-plan.md)
- [An MCP server for start lists and results](mcp-plan.md)
- [Apturo Uploader as an installable app](uploader-app-plan.md)
- [A camera uploader for iPhone](camera-uploader-plan.md)
- [Hosting the Apturo ledger on AWS, and CI/CD](hosting-plan.md)
- [Keeping the ledger to three months](retention-plan.md)
- [The slalom race compiler: storage and working together](slalom-plan.md)
- [The slalom race compiler: brief for the screen design](slalom-ui-brief.md)
- [Uploaders and the clock check in the slalom app](slalom-uploaders-plan.md)

## The project

- [Contributing](../CONTRIBUTING.md)
- [How issues become changes](triage.md)
- [Code of conduct](../CODE_OF_CONDUCT.md)
- [Security](../SECURITY.md)
