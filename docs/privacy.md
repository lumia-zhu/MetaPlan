# Data and privacy

MetaPlan Desktop is a single-user Windows application. It starts in Local mode. You can use it without registering or creating a cloud account.

## What is stored

| Data | When written | Purpose |
| --- | --- | --- |
| Tasks, notes, check-ins, profile and reminders | When entered | Show your list, reminders and reflection history |
| Task events, timing, selected suggestions and activity within the app | During use, including Local mode | Build the daily and weekly views and restore progress |
| Reasons for getting stuck, assistant conversations and reusable summaries | When using these features | Resume conversations and personalize suggestions |
| Computer activity | Only after enabling **Record computer activity** | Estimate active time and summarize foreground application usage |
| Provider preferences and optional API key | When you enable AI | Authenticate with the provider you select |

On Windows the personal workspace lives under `%APPDATA%\MetaPlan Desktop\personal`. The demo uses `%APPDATA%\MetaPlan Desktop\demo`. Files include JSON records and browser storage. Protect your Windows account. Ordinary task and conversation files are readable by someone with access to these folders.

## Activity recording

The activity switch starts off. When enabled, MetaPlan checks idle time and samples foreground application names every two seconds, including when the window is hidden. It records aggregate activity in 30-second windows. The sampler stores app names, timing and counts. It does not store keystrokes, screenshots, page URLs or window titles. Turn the switch off to stop future sampling. Existing records remain.

## Model requests

Demo replies are simulated locally. Local mode makes no model requests. Choosing a model provider and saving settings enables automatic first steps, suggestions, reflection dialogue and memory processing. These requests can include task titles and notes, your name and profile, obstacles, mood, recent conversations, remembered strategies, app usage and timeline summaries. The provider handles the submitted text under its own policies.

When AI is on, the app may prefetch suggestions and process unfinished reflections in the background. It may retry an unsuccessful request. Switching AI off prevents new model requests. Requests already sent may still complete.

Enter the full endpoint, model IDs and key in **Settings → AI & Privacy**. Use HTTPS, or HTTP on a loopback address for a local server. The main process uses the operating system through Electron safeStorage for the saved key. The settings read API does not return the key. Changing endpoints requires entering a key again. Saving Local mode removes the saved key.

## Remove local data

1. To remove a specific memory, use **Settings → AI Memory**. Related task and conversation history stays on disk.
2. If enabled, disable Windows startup and computer activity in **AI & Privacy**. Choose **Quit MetaPlan** in the tray.
3. To reset a workspace, back up any wanted records and remove that workspace folder. Removing the folder clears local settings and history. Copies held by an external AI provider are governed by that provider.
