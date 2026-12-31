# T-Translate User Guide

This guide ships with the app and can be read offline under Settings → User Guide. The copy on GitHub is the same file.

## 0. Getting started

### 0.1 Install and first launch

- Double-click the installer. You can pick the install folder.
- Uninstalling asks whether to keep your data (settings, history, downloaded models). Keep it and it is back after a reinstall; choose not to and all of it is deleted for good.
- After installing, right-clicking a .pdf, .docx or .txt file shows "Translate with T-Translate", which opens the file for translation straight away.
- The first launch shows a one-page tour. Click "Get started" to enter the main window.
- Google Translate works right away and needs the internet. To translate without the internet, put the built-in model file into the models folder (chapter 5), or run LM Studio or Ollama on this computer. If the translation panel says no translation source is available, click "Set up".
- The settings page shows only the common items at first; click "Show all settings" at the bottom left to see everything.
- The close button in the main window minimizes the app to the tray. To quit for real, right-click the tray icon and choose "Quit".

### 0.2 Tray icon

- Single click: turn select-to-translate on or off. When it is on, the tooltip shows a ✓.
- Double click: open the main window.
- Right-click menu: Screenshot Translate, Floating Window, Selection Translate, Settings, Quit.
- To start the app with Windows: Settings → Appearance → Startup, turn on "Launch at startup". Turn on "Enable selection translate on startup" as well. Selection translate then turns on by itself about a minute after boot, without touching the tray.

### 0.3 Global shortcuts

These five work in any program:

- **Alt+Q**: screenshot translate
- **Ctrl+Shift+W**: show / hide the main window
- **Ctrl+Alt+G**: open / close the floating window
- **Ctrl+Shift+T**: turn select-to-translate on or off
- **Ctrl+Alt+Space**: make the floating window capture again

All of them can be changed under Settings → Appearance → Shortcuts. If the app reports at startup that a shortcut is taken by another program, pick a different combination. The full list is in chapter 6.

### 0.4 The three privacy modes

Switch under Settings → Privacy:

- **Standard**: everything on, history saved automatically.
- **Incognito**: nothing is saved; closing the window clears everything.
- **Offline**: no network at all; only translation sources and recognition engines on this computer are used.

The Privacy page has a feature-by-feature comparison table of the three modes.

## 1. Main window

The main window has five pages: Translate, History, Favorites, Settings, Documents. Click the icons or press Ctrl+1 to Ctrl+5.

### 1.1 Translation panel

**Languages**

- Source language on the left, target on the right. Leave the source on "Auto Detect" and the app works it out.
- The swap button in the middle exchanges the two.
- The language list is grouped by first letter with an index strip on the right; recently used languages sit at the top.

**Tone**

Three tone buttons under the languages: Natural (everyday), Precise (technical, academic), Formal (business, official). Pick one and translations follow it.

**Source box**

- Type or paste text. Press Ctrl+Enter or click "Translate".
- While it translates, the button becomes "Stop". Click it to stop. The text that already came in stays on screen and does not go to history.
- With "Auto Translate" on (Settings → Translation), translation starts shortly after you stop typing.
- "Input Completion" is on by default: while you type, if a sentence in your history or glossary starts the same way, a grey hint shows the next short piece of it, up to a natural stop (the end of a phrase, or a comma). Tab accepts it, Esc hides it. Pause again after accepting and it shows the next piece.
- It also suggests words when you type English. Stop in the middle of a word (3 letters or more) and the Windows typing predictor finishes it. Type a space, and if the first source in your list that can chat is the built-in model, it guesses the next word. When it is not sure, it shows nothing.
- The proofread button fixes English typos and grammar right in the source box. To get your text back, click "Undo" on the message or press Ctrl+Z. The button shows only when a model that can chat is available.
- Misspelled words in the source box get a red underline; right-click for suggestions and "Add to Dictionary". This is the Windows spellchecker: it knows the languages installed in Windows and never goes online.
- Buttons above the box: screenshot OCR, import image, paste, clear, proofread, read the source aloud.
- You can also drop an image or a .txt / .md file onto the box: images are recognized first, text files are read in.
- If the clipboard holds an image, "Paste" recognizes the text in it.

**Translation box**

- The translation can be edited in place. After an edit, a version switch appears at the top right so you can flip between the original translation and your edit.
- Buttons above the box: copy, style rewrite, favorite, read aloud. When the text is long enough, "Summarize" appears too (see 1.5).
- **Style rewrite**: pick a reference text from the style library and have the model rewrite the translation in that tone, with a strength setting. The style library is maintained on the Favorites page, see 1.3.
- **Favorite**: opens a dialog for tags and notes; with a chat-capable source the app suggests tags and a summary. Tick "Mark as style reference" to save it into the style library.

**Terms**

- When the glossary has a term and the translation did not use it, a hint appears under the translation: apply it, ignore this time, or never remind for this term.
- If the translation still contains a glossary word untranslated, it is replaced with your rendering; a toast at the bottom offers "Undo".

### 1.2 History

- Every translation is saved here automatically; nothing is saved in incognito mode.
- Search at the top, filter by time (today / this week / this month) and by origin (main window / selection / screenshot / floating window).
- Card view and table view; the table sorts by time, language and length.
- Click an entry to flip between source and translation, double-click for details. Entries with AI results are marked and show them in the details.
- Each entry can be copied (source or translation), favorited, restored into the translation panel for editing, or deleted.
- "Select" enters multi-select: Space selects, Esc leaves, and you can delete in bulk.
- "Export" saves history to a file, "Import" reads it back; import is off in incognito mode.
- In search results, ↑↓ move and Enter copies the translation.
- History keeps the latest 1000 entries. When it is full, the oldest ones are deleted. Favorite the ones you want to keep, or save them with "Export".
- To clear old entries automatically, set the days under Settings → Privacy → Data management → "Auto-delete history after".

### 1.3 Favorites

- Click the star in the translation panel, in history, on a selection card or in the floating window.
- Folders on the left: Work, Study and Life by default, which you can add to or delete; two fixed ones: **Glossary** and **Style library**.
- Each favorite can have tags and notes, can be moved between folders, and tags can be generated by AI.
- Tags sit at the bottom left, one row only. Click the arrow next to them and all tags fill the left sidebar; pick one and the right side shows only the favorites that carry it, pick the same tag again to clear the filter. Click the arrow or press Esc to close.
- **Glossary**: stores "original word → your rendering". After a translation, if the result still contains the original word untranslated, it is replaced with your rendering. This works in the main window, documents, selection, the floating window and listen captions. If the model already translated the word another way, nothing is changed; the main window shows a hint under the translation instead (see 1.1).
- A term only applies when translating into the language it was saved for, so the same word can have one rendering for Chinese and another for French. Terms brought in with "Import Terms" count as the current target language.
- English terms match whole words only. Save phrases rather than very short words such as `token`.
- "Import Terms" and "Export Terms" support JSON, CSV and TBX. The document translator's "Check terms" uses the same entries.
- **Style library**: the reference texts for "Style rewrite" in the translation panel. Tick "Mark as style reference" when saving, or toggle it on the favorite card.

### 1.4 Document translation

- Nine formats: plain text, Markdown, SRT subtitles, WebVTT subtitles, PDF, Word (.docx), CSV, JSON, EPUB. One file up to 20 MB.
- Drop a file in or click to choose. Right-clicking a .pdf / .docx / .txt in Explorer and choosing "Translate with T-Translate" opens it here too.
- Encrypted PDFs ask for the password. Scanned PDFs have no text layer, so the app runs OCR page by page; set up an OCR engine in Settings first. Pages whose text layer is garbled are read by OCR too.
- PDFs are split into the original paragraphs. Running headers, footers and page numbers are dropped, and each table row becomes one paragraph.
- With the layout model installed and GPU acceleration on, each PDF page is read for layout first: text inside formulas, figures, headers and footers is no longer translated as body text, and tables are translated row by row. Loading shows layout progress page by page; the first PDF after each start takes a few seconds longer. Download the model under Settings → Documents.
- The document is shown paragraph by paragraph, stacked or side by side. The outline on the left jumps to headings. Click « at its top to fold it into a thin bar; hover the bar to show the outline for a moment.
- When a file holds text its pages do not show (white text, hidden font, tiny text, covered text), a line at the top says how many places there are. That text is not translated and not given to AI. Click "Show" to step through it, or "Translate anyway" to treat it like the other paragraphs. Works for PDF, Word, EPUB and Markdown comments. For scanned PDFs, a few pages are compared with text recognition on this computer; nothing is sent out.
- A paragraph marked "May be incomplete" has a translation much shorter than its source. The text may contain instructions aimed at the AI, so compare it with the source.
- Each PDF paragraph has a locate button (crosshair icon, "Show on the original page"): it opens the "Original page" panel on the right at that page with the paragraph outlined, so figures, tables and formulas can be read against the original. In a narrow window the outline steps aside while the panel is open.
- "Start Translation" translates paragraph by paragraph; you can pause, resume and stop. Failed paragraphs can be retried one at a time or all at once with "Retry Failed".
- Every translated paragraph can be edited, retranslated or copied.
- The "Parallel" switch at the bottom translates several paragraphs at once; turn it off if a local model is unstable.
- The "Glossary" switch at the bottom controls whether glossary terms are applied.
- Closing the app mid-way is fine: opening the same file again within 7 days offers to restore the previous progress. Progress is stored encrypted on this computer; incognito mode does not store it.
- **Export**: bilingual or translation-only TXT, Markdown and Word (.docx); PDF through the print dialog; subtitles as SRT or VTT. Markdown, Word and PDF keep headings and tables, with the original above the translation in each cell.
- **Explain and summarize**: each paragraph has "Explain this paragraph"; after two or more explanations you can summarize the explained paragraphs; the whole-document "Summarize" button reads the original text part by part on a local model, and on an online model explains every paragraph first and then summarizes (billed per use). Once there is a summary, switch between "Paragraphs" and "Summary" above the list.
- When the text holds words that seem written for an AI (such as an order to list only the advantages), the summary leaves them out and says how many below it. "Show" lists them, and "Summarize anyway" makes the summary again with them in. Summaries in the main window, selection card and floating window do the same, except when a vision model reads the capture itself.
- **Check terms**: checks the whole document against the glossary, lists what can be replaced, and lets you undo one at a time. No model is involved.
- The statistics button at the bottom right shows paragraph counts, characters and time; when a document finishes while the window is in the background, a system notification appears.

### 1.5 AI actions

AI actions add a layer of understanding on top of translation, such as summarizing a passage into key points or explaining a block of content.

- Two built in: **Summarize** (translation panel, selection card, floating window; only when the text is long enough) and **Explain** (the floating window's explain mode and every paragraph of a document).
- They need a chat-capable source: the built-in general model, LM Studio, Ollama, OpenAI, DeepSeek, Gemini, Claude and the like. Traditional sources such as Google Translate, DeepL, Baidu and Microsoft cannot do them; their cards, once expanded, say "No AI actions".
- Results show under the translation and can be folded; they are also attached to the matching history entry and visible in its details.
- With a vision model set up, screenshot content is handed to the vision model as an image; the button says so.
- The length threshold for "Summarize" and importing more actions are under Settings → AI Actions.

### 1.6 Title bar and window behavior

- Minimize, maximize and close sit at the right of the title bar. Close only minimizes to the tray; the app keeps running.
- Drag the title bar to move the window; F11 for full screen.
- The status bar at the bottom shows the current state (ready / translating), the language pair, today's translation count and the version.
- Every page keeps its content when you switch, so a running document translation survives a trip to History and back.

## 2. Select to translate

Select text in any program and translate it.

**Turning it on and off**

- Single-click the tray icon, press Ctrl+Shift+T, or turn on "Enable Selection Translation" under Settings → Selection. When it is on, the tray tooltip shows a ✓.
- It is off when the app starts. To have it on after boot, see 0.2.

**How it works**

1. Drag to select text, or double- or triple-click a word or paragraph.
2. Release the mouse and a small icon appears next to it. It disappears after a few seconds if you do not click it (the time is a setting).
3. Click the icon and the translation card pops up.
4. Buttons on the card: show source, copy translation, read aloud, close. Right-clicking the card also closes it. "Summarize" appears when the text is long enough.
5. The card disappears after a while; it stays open while the mouse is on it or while it reads aloud.

**Pinning a card**

- Drag a card and it stays pinned; the next selection opens a new card. Pinned cards close with a right click; up to 8 can be pinned at once.

**CapsLock direct mode**

- With "CapsLock Direct Mode" on under Settings → Selection, selecting text pops the card up directly while the CapsLock light is on, no icon click needed. Turn CapsLock off to get the normal flow back; typing capitals is unaffected.
- In terminal programs (Windows Terminal, Command Prompt and the like) the icon still comes first.

**Code and formulas**

- When you select code, a stack trace or a formula, the card explains it instead: what the code does and its key steps, where an error went wrong and the likely causes, what a formula means and what its symbols stand for, without working out a result. The card briefly says "Explained as code" or similar.
- This needs a model that can chat (the built-in model, LM Studio and the like); without one, the card translates as usual. Turn off "Explain code and formulas" under Settings → Selection if you don't want it.

**Related settings** (Settings → Selection)

- Triggering: enable selection translate, CapsLock direct mode; character limits (selections that are too short or too long are not translated; the default is 2 to 2000 characters); button auto-hide time.
- Selection window: show source by default, close after copy, explain code and formulas, Rainbow selection window (a colorful alternative look), window opacity.
- Screenshot output is under Settings → Translation: whether a screenshot becomes a pin, or its result appears in the selection window or the main window. Pin is the default, see 3.2.

## 3. Floating window

The floating window is a transparent window you lay over what you want to read; it translates the text underneath. Open it with Ctrl+Alt+G or "Floating Window" in the tray menu.

### 3.1 Glass, always on top, scattered vs unified

**The window itself**

- Drag the strip at the top to move it, drag the edges to resize it. It always stays above other windows.
- Click the small bar at the top to adjust opacity; the default opacity is under Settings → Floating Window.
- Three modes at the top: Screenshot translate, Explain, Listen. Listen needs a recognition model first (see 3.3).
- By default the floating window is invisible to screenshot and recording tools. To include it, turn on "Allow the overlay in screenshots and recordings" under Settings → Floating Window.

**Capture**

- Place the window over the content, press Space or click the camera button, and the app recognizes and translates the text underneath. Press Space again to clear.
- Two layouts: **scattered** puts each block of translation at the position of the original text, good for interfaces, word lists and comics; **unified** merges everything into one translation, good for articles. "Auto" decides by content; fix it under Settings → Floating Window → Display mode. A small badge at the bottom right tells you which one was used.
- In scattered mode every block can be dragged; double-click a block to turn it into its own small window that outlives the floating window.

**Auto refresh**

- Click the auto-refresh button and pick an interval (2, 3, 5 or 10 seconds); the app keeps capturing the same area and does nothing while the content is unchanged. Good for live captions and meeting subtitles.
- Moving the window, a manual capture or closing the window stops it.

**Click-through**

- Click the click-through button and clicks on the content area go to the program underneath, for example to turn comic pages; the top strip stays clickable, Esc exits.
- Holding Alt is a temporary click-through; release to restore.

**Explain mode**

- Switch to "Explain" and a capture is explained instead of translated, with the result in the window. Needs a chat-capable source, see 1.5.

**Other**

- Ctrl+H opens recent translations.
- The floating window uses the engine chosen under Settings → OCR by default; you can pick a different one under Settings → Floating Window.

### 3.2 Screenshot OCR

- Press Alt+Q, or use "Screenshot Translate" in the tray menu or the screenshot button in the translation panel. The screen dims; drag out a box. Any monitor works.
- By default you confirm with ✓ or Enter and cancel with Esc. To skip the confirmation, turn off "Show Screenshot Confirm Buttons" under Settings → OCR.
- Where the result goes is set under Settings → Translation → Screenshot output: **pin** (the default) keeps the screenshot on screen where you took it and covers it with the translation when ready; **selection window** shows a translation card next to the box, like the selection card; **main window** fills the recognized text into the translation panel and translates it.
- If the chosen OCR engine cannot run (for example the vision model is not installed yet), the app falls back to local recognition and says so in the result.

**Working with a pin**

- Click: switch between the original and the translation.
- Drag on text: select it, Ctrl+C copies. Drag anywhere else: move the pin.
- Wheel: zoom. You can also drag an edge or a corner.
- Double-click: shrink it to the screen edge. Hover to see it full size, double-click again to put it back.
- Right-click: copy what the pin shows (the original or the translated image) and close it. Esc closes without copying.
- Pins read with local OCR first and translate each passage in place. Only an image local OCR cannot read goes to the engine chosen under Settings → OCR (a vision model, say); vision models give no positions, so the translation covers the whole image over a blurred copy of it.
- Up to 8 pins at a time; a new one closes the oldest. Pins stay in memory and are never saved.

### 3.3 Live captions (listen mode)

Turns the sound playing on this computer into captions and translates them in real time. Audio is processed in memory only and never saved.

**Preparation**

- Download the "Base model" under Settings → Audio → Listen. For text that appears while speech is still going, add the "Draft engine"; for better accuracy with music or noise, place one of the models under "High-accuracy models" using its links, then switch the final tier to high accuracy.

**Use**

1. Switch to "Listen" at the top of the floating window.
2. Pick the sound source: all sound, or one program only (needs Windows 11).
3. Pick the recognition language (auto works) and the translation target (or no translation).
4. Click start. Captions appear: a line for what is being said, which turns into a final line, followed by its translation. The small bar at the top left moves with the sound so you can see audio is arriving.
5. Hover a line to read it aloud; capture pauses while it speaks and resumes afterwards.
6. Click stop to finish.

**Subtitle files**

- On stop or when switching sources, captions are saved as an .srt file under `data\listen` in the app folder; the newest 20 are kept. The folder button at the top opens it. Nothing is saved in incognito mode.
- To turn auto-save off, use Settings → Audio → Listen.

**Hints**

- "No sound detected": check whether the system volume is muted.
- "Sound, but no clear speech recognized for a while": try another recognition language.
- When the chosen program exits, capture switches back to all sound.

**Browser extension**

The T-Caption extension shows captions on web videos and can put a translation under each paragraph of a web page, all through T-Translate on this computer. It comes with the installer and works in Chrome and Edge.

Install it once:

1. At the bottom of Settings → Audio → Listen, click "Open extension folder".
2. In Chrome, open chrome://extensions (in Edge, edge://extensions) and turn on Developer mode.
3. Click Load unpacked and pick the folder you just opened.

After an app update, click the reload button on the extension to update it.

Connect it:

1. In the same place, turn on "Allow the browser extension to connect". It is off by default.
2. Click "Pair", then click connect in the extension within 60 seconds. You only pair once.
3. "Regenerate token" stops every paired extension until you pair it again. Use it if you think the token leaked.
4. When you start listen mode in the floating window, the extension's captions stop. The floating window comes first.

Using it:

- Works on YouTube, Bilibili, TikTok and pages that play a video file directly. Captions appear as soon as the video has sound: site captions are translated, otherwise the sound is recognized. On Netflix its own subtitles are translated, the ones in the language you hear first.
- Have your own subtitle file (SRT / VTT / TTML)? Drop it on the video to use it.
- Captions out of step with the sound: in the popup, click − / + next to Timing, 0.5 s a step, for the current video only. The popup also has Pause each line (the video pauses after every line).
- Other sites: on that page, click the T-Caption icon in the browser toolbar and choose 'Allow on this site'. It takes effect as soon as the browser agrees.
- The toolbar popup switches the display mode, the text size and the target language, and exports captions (SRT / VTT). Set Show to Off to turn the extension off. To turn it off on one site only, click “Turn off on this site” in the popup on that site; the whole site goes off, subdomains included. The extension's options page lists the sites you turned off, each with a remove. Captions of videos you have watched are cached and show again at once; the options page shows the connection, the cache and the blocked sites as numbers at the top, and lists cached videos ten to a page (title, site, time): tick some to delete them or export them as SRT, or clear them all.
- Translate a page: right-click it and choose “Translate page (bilingual) / Show original”. Each paragraph gets its translation below it, and more is translated as you scroll. Choose it again to go back. You do not need to allow the site first. Menus, buttons, input boxes and code are left alone. When T-Translate is not running, click “Use the browser’s translator” at the bottom right (Chrome 138 or later; one click per site the first time, and it may download a language pack).
- Protected (DRM) video has no readable audio. A line on the video offers to let T-Translate listen to the system sound instead.

## 4. Settings

Click "Settings" in the main window, or press Ctrl+4 / Ctrl+,. Pages are on the left; the box at the top searches settings. At first only the common pages are listed; click "Show all settings" at the bottom left for everything, and click again to go back.

Most settings need "Save Changes" at the bottom right; theme, language, shortcuts and opacity apply immediately and need no save.

### 4.1 Providers

- The upper part lists enabled sources; they are tried in order and the first success wins. Drag cards to reorder.
- On each card: the switch on the right enables or disables it; click the card or the gear to open its configuration (API address, key, model name). The bottom row has "Test Connection" and a link: "Get API Key" for sources that need a key, "Website" for the rest. The built-in model has no connection test; use "Self-test" in its card.
- The lower part lists disabled sources; click "Enable" to add one.
- An expanded card shows a type tag next to its name: AI model, professional API, traditional. The last two carry "No AI actions" in the same tag: they only translate and cannot summarize or explain.
- The built-in model's card shows whether it runs on the GPU or the CPU, whether it is loaded and how fast it is, with self-test and unload buttons.
- Keys are stored encrypted on this computer; the settings file never holds them in plain text.

### 4.2 Translation

- Auto translate: starts after you stop typing; the delay is adjustable below.
- Input Completion: a grey hint shows the next short piece of a sentence from your history or glossary that starts the same way; when you type English, it also finishes the word you are typing and guesses the next word. Tab accepts it.
- Streaming output: the translation appears word by word.
- When the content is already in the target language: show the source, or translate back into your source language. Applies to selection and the floating window. It counts only when nearly all of the text is in the target language; a few foreign names or terms don't matter. A whole foreign sentence, or text that is mostly foreign, is translated in full.
- Screenshot output: pin (the default), selection window or main window, see 3.2.
- Custom languages: languages added at the bottom of the language picker are listed here and can be removed. Google Translate does not support them; whether they translate depends on the model in use.
- Translation cache: repeated text returns the cached result; clear it under Settings → Privacy → Data management.

### 4.3 Selection

See "Related settings" in chapter 2.

### 4.4 Floating Window

- Window: display mode (auto / scattered / unified, see 3.1), default opacity, allow the overlay in screenshots and recordings (off by default).
- OCR engine: follows the OCR page; "Go to Settings" takes you there.
- Shortcuts: the open/close shortcut (as set under Appearance → Shortcuts), Space to capture, Esc to close; the full list is in 6.3.

### 4.5 Documents

- Max characters per segment: longer paragraphs are split at this size.
- Segments at once: how many paragraphs parallel mode translates together. 1 to 2 for local models; online APIs can go higher. The built-in model on a graphics card takes 4 at a time by itself; set this to 1 to keep it at one by one.
- Default display style: stacked or side by side.
- Smart filter: one switch, on by default. It skips paragraphs under 10 characters (headings are exempt), paragraphs without words (page numbers, rows of figures), code blocks, and paragraphs already in the target language. Turn it off to translate everything.
- PDF layout analysis: the layout model (PP-DocLayoutV3, about 112 MB to download). Once installed, each PDF page is read for layout before it is split: text inside formulas, figures, headers and footers is not translated as body text, and tables are translated row by row. It takes effect only while GPU acceleration is on; when it is off, a note here points to Local model → Local engines.
- The supported file formats are listed in the upload area of the Documents page.

### 4.6 AI Actions

- All actions sit in one list, each row saying where it appears (selection, main panel, floating window, documents). The built-in Summarize, Explain and Summarize explained carry a lock and cannot be removed.
- The Summarize row has its length threshold on the right: Summarize shows once the content reaches it; lower it if the button does not show when you expect it.
- Import: "Import a config file" takes a JSON file with one action or a set; save to apply. Invalid files are rejected with a reason. Imported actions follow the built-in ones and can be removed.

### 4.7 Local model

The model that ships with the app; you download the files yourself and put them into the models folder, see chapter 5.

- Model: which one to use. The general model translates and runs AI actions; the translation-only model only translates, and AI actions automatically move to another AI source while it is selected. Right under the choice is that model's file: installed / not installed / file mismatch, with official and mirror download links. After placing a file, click "Rescan", or "Open folder" to look.
- Local engines: one "Use the GPU" switch. When on, local OCR, neural voices, the local model, the built-in vision model, PDF layout analysis and the high-accuracy listen tier run on the GPU; each engine self-tests first and stays on the CPU if it cannot, no restart needed. The standard listen tier always stays on the CPU. Below it, one row per kind of engine (neural voices include GPT-SoVITS voices; listen recognition covers both tiers and shows the one in use): whether it runs on the GPU or the CPU right now, whether it is running ("Working" with a blinking dot while it is busy), its self-test result and speed. If the computer has a graphics card and this switch was never touched, the main window asks once, in the bottom right corner, after the built-in model has been used.
- Custom models (developer): when on, other GGUF files in the folder become selectable and can be probed, with a trial report. These are unverified; judge the results yourself.

### 4.8 OCR

- Recognition language: auto by default. Chinese, English, Japanese and most Latin-script languages are built in; Korean, Cyrillic, Devanagari, Arabic and others need a language pack downloaded below. The same group holds the screenshot options: show confirm buttons; enlarge small images for better recognition of small text.
- Engines come in three groups; click "Use" to make one the default. Until you choose, it is local OCR:
- **Local engines**: Local OCR (built in, milliseconds) and Windows OCR (ships with Windows, no download, modest quality). Local OCR has a model tier (standard / high accuracy, the latter better on blurry photos and stylized text, about 95 MB to download), the language pack list, and an engine recheck.
- **Vision models**: the built-in vision model (two files you download yourself, usable only with GPU acceleration on; simple captures still go to local OCR; captures with tables, formulas or charts, or that local OCR cannot read well, go to the vision model. Without the layout model, large images and columns go too) and LLM Vision (the LM Studio / Ollama address and a vision model name; when it does not answer, that capture goes to local OCR with a notice).
- **Online services**: OCR.space, Google Vision, Azure, Baidu OCR, each with its key. Disabled automatically in privacy modes.

### 4.9 Audio · Listen

- On the "Audio" page, switch to "Listen" at the top; its tag says whether recognition is ready.
- Recognition model list: base recognition model (required), draft engine (optional, text while speech is still going). Download, update and uninstall live here. An old high-accuracy engine installed earlier is listed here too; it is no longer used and can be removed.
- Final tier: standard / high accuracy. High accuracy needs one of the "High-accuracy models" in place first. If none is in place when listening starts, the floating window says so once and that session uses standard recognition.
- High-accuracy models (right under the final tier): Qwen3-ASR 1.7B and 0.6B, two files each, with whether they are in place, download links, the model folder, "Re-detect", and which one the next listen session uses. The 1.7B runs when GPU acceleration is on and the dedicated GPU has 8 GB or more of video memory, otherwise the 0.6B; if only one is in place, that one runs.
- Auto-save captions on stop or switch: on by default.
- Browser extension (at the bottom): off by default. Installing, turning it on and pairing are in 3.3.

### 4.10 Audio · Speak

- On the "Audio" page, switch to "Speak" at the top; its tag names the engine that reads aloud right now.
- Enable Text-to-Speech: when off, no read-aloud buttons are shown anywhere.
- Engine: system voices (no download), neural voices (voice packs required, more natural), external service (appears once an address is filled in).
- Now speaking: what is actually in use, with a preview. If the chosen engine cannot speak, system voices take over automatically.
- Voices: neural voices are chosen per language (Chinese, English) through a picker with search and preview; system voices can be fixed to one, or chosen automatically by text language.
- External speech service: address, key, model and voice, then "Test and listen". Not available in offline mode.
- Rate and volume sliders. When the chosen voices cannot change speed (such as Gove), the rate slider is hidden.
- Voice packs: listed at the bottom of the read-aloud settings, where you download and uninstall them. GPT-SoVITS voices such as Gove need a shared base: the first download asks once and installs the base with the voice, and uninstalling the last voice that uses it removes the base too. Installs and removals take effect right away, no restart.

### 4.11 Appearance

- Interface language: 中文 / English.
- Theme: Default, Fresh, Dark.
- Startup: launch at startup, enable selection translate on startup.
- Notifications: system notification when a long task finishes.
- Shortcuts: the five global shortcuts; click one and press a new combination, or reset to defaults.

### 4.12 Privacy

- Three modes at the top: standard / incognito / offline, with a table below showing each feature's state in all three modes; the current mode's column is highlighted.
- Data management: everything about your data is in this one group, top to bottom:
- **Storage locations**: where the data and models folders are, with buttons to open them; models left elsewhere by an older version can be moved with "Move to program folder", and the old folder cleaned afterwards with "Clear old folder".
- **Usage**: how much history, favorites, cache, document progress, settings and logs take up; "Auto-delete history" in days, 0 means never.
- **Migration**: "Export Migration Pack" bundles settings, glossary, favorites and custom languages into one file; "Import Migration Pack" on another computer lets you pick which parts to take. API keys and model files are never included.
- **Clear**: clear history, clear cache, or clear all data.

### 4.13 About

- Top row: version, "Check for Updates", GitHub, open the log folder. A new version can be downloaded and installed from here, or fetched from GitHub by hand.
- Core features.
- Footer: reset all settings (API keys are kept).
- Storage locations are under 4.12 Privacy → Data management; GPU acceleration and engine status are under 4.7 Local model.

## 5. Models and downloads

The app ships without models. Small ones download with one click on the settings pages; large ones (hundreds of MB to over 2 GB) are not distributed through our servers: download them from the links below and place them in the models folder. Every model runs on this computer; once downloaded, nothing goes online.

The models folder is shown under Settings → Privacy → Data management and can be opened from there. By default it is `models` inside the install folder, with four subfolders:

- `llm-models`: the built-in model, the built-in vision model and the high-accuracy listen models
- `ocr-models`: OCR language packs, the high-accuracy model and the layout model
- `asr-models`: listen recognition models
- `tts-models`: neural voice packs

### 5.1 Built-in models (manual download)

Put the file into `models\llm-models`, keep the original file name, then click "Rescan" under Settings → Local model. The app verifies the file and only uses it after a successful check; "File mismatch" means an incomplete download or a different version, so download it again.

The exclamation mark next to the model name lists every text model the app supports; a check means the file is on this computer. Older models replaced by newer ones sit under Archived, and still work if you have the file.

**Qwen3-1.7B** (general, default): translation plus every AI action. File `Qwen3-1.7B-Q8_0.gguf`, about 1.8 GB, needs 8 GB of RAM.

- Official: https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf
- Mirror: https://hf-mirror.com/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf

**PLaMo 3 Translate 2B** (translation only): more accurate on Japanese, technical text and formatting, supports 53 languages, cannot summarize or explain. File `plamo-3-translate-2b-Q4_K_M.gguf`, about 1.8 GB, needs 8 GB of RAM.

- Official: https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF/resolve/main/plamo-3-translate-2b-Q4_K_M.gguf
- Mirror: https://hf-mirror.com/pfnet/plamo-3-translate-2b-GGUF/resolve/main/plamo-3-translate-2b-Q4_K_M.gguf

**Hy-MT3-1.8B** (translation only): fast, supports more than 100 languages, cannot summarize or explain. File `Hy-MT3-1.8B-Q8_0.gguf`, about 1.9 GB, needs 8 GB of RAM.

- Official: https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q8_0.gguf
- Mirror: https://hf-mirror.com/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q8_0.gguf

**PaddleOCR-VL-1.6** (built-in vision model): both files are needed, the main model about 0.9 GB and the image encoder about 0.9 GB. Usable only with GPU acceleration on. After placing them, click "Re-detect" under Settings → OCR → Vision models.

- Main model, official: https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF/resolve/main/PaddleOCR-VL-1.6-GGUF.gguf
- Main model, mirror: https://hf-mirror.com/PaddlePaddle/PaddleOCR-VL-1.6-GGUF/resolve/main/PaddleOCR-VL-1.6-GGUF.gguf
- Image encoder, official: https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF/resolve/main/PaddleOCR-VL-1.6-GGUF-mmproj.gguf
- Image encoder, mirror: https://hf-mirror.com/PaddlePaddle/PaddleOCR-VL-1.6-GGUF/resolve/main/PaddleOCR-VL-1.6-GGUF-mmproj.gguf

The same links are on the Local model and OCR settings pages and open in your browser. All three models are Apache-2.0.

### 5.2 High-accuracy listen models (manual download)

More accurate with music or noise, 30 languages. Pick one of the two sizes; each has two files (main model and audio encoder). Put them into `models\llm-models` with their original names, click "Re-detect" under Settings → Audio → Listen, then switch the final tier to "High accuracy". The 1.7B runs when GPU acceleration is on and the dedicated GPU has 8 GB or more of video memory, otherwise the 0.6B; if only one is in place, that one runs.

**Qwen3-ASR-1.7B**: more accurate; take it if your dedicated GPU has 8 GB or more of video memory. Main model about 2.2 GB, audio encoder about 0.36 GB; about 3 GB of video memory while running.

- Main model, official: https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/Qwen3-ASR-1.7B-Q8_0.gguf
- Main model, mirror: https://hf-mirror.com/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/Qwen3-ASR-1.7B-Q8_0.gguf
- Audio encoder, official: https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/mmproj-Qwen3-ASR-1.7B-Q8_0.gguf
- Audio encoder, mirror: https://hf-mirror.com/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/mmproj-Qwen3-ASR-1.7B-Q8_0.gguf

**Qwen3-ASR-0.6B**: take it without a dedicated GPU or with less than 8 GB of video memory. Main model about 0.8 GB, audio encoder about 0.2 GB; about 1.5 GB of RAM while running on the CPU.

- Main model, official: https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf
- Main model, mirror: https://hf-mirror.com/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf
- Audio encoder, official: https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf
- Audio encoder, mirror: https://hf-mirror.com/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf

Both models are Apache-2.0. The old high-accuracy engine that used to sit in `models\asr-models` is no longer used; remove it from the recognition model list under Settings → Audio → Listen.

### 5.3 Models downloaded inside the app

Click "Download" on the settings pages. You can click "Cancel" while a download is running. Downloads are blocked in offline mode.

- **OCR language packs** (Settings → OCR): Korean, Cyrillic, Devanagari, Arabic, Tamil, Telugu, Kannada; one pack covers every language written in that script. Plus the high-accuracy model, about 95 MB.
- **Layout model** (Settings → Documents): about 112 MB, used for PDFs only while GPU acceleration is on.
- **Listen recognition models** (Settings → Audio → Listen): the base recognition model, about 153 MB, required; the draft engine, about 168 MB, optional.
- **Neural voice packs** (Settings → Audio → Speak → Voice packs): Kokoro (103 Chinese and English voices), MeloTTS (one female voice that reads mixed Chinese and English most naturally) and Gove (a GPT-SoVITS male voice for Chinese and English, about 250 MB; about 880 MB with the base on the first download).

If a download fails inside the app, fetch the archive from the release page by hand:

- OCR language packs: https://github.com/Tianao0110/T-Translate/releases/tag/ocr-models
- Listen models and voice packs: https://github.com/Tianao0110/T-Translate/releases/tag/audio-models

Extract the archive into a folder, put it into the matching subfolder (`ocr-models`, `asr-models` or `tts-models`), and click "Refresh" on the settings page.

### 5.4 Local model servers

Besides the built-in model, the app can use LM Studio or Ollama running on this computer: install the software, load a model, and enable the matching source under Settings → Providers. The address is prefilled; change it only if you use a different port. Vision models (the LLM Vision engine) use the same address.

## 6. All shortcuts

### 6.1 Global

Work in any program; change them under Settings → Appearance → Shortcuts:

- **Alt+Q**: screenshot translate
- **Ctrl+Shift+W**: show / hide the main window
- **Ctrl+Alt+G**: open / close the floating window
- **Ctrl+Shift+T**: turn select-to-translate on or off
- **Ctrl+Alt+Space**: make the floating window capture again

### 6.2 Main window

- **Ctrl+1 to Ctrl+5**: switch to Translate, History, Favorites, Settings, Documents
- **Ctrl+Enter**: translate the text in the source box
- **Ctrl+F**: search on the History, Favorites and Documents pages
- **Ctrl+,**: open Settings
- **F11**: full screen on / off
- **Ctrl+Q**: quit

### 6.3 Floating window

- **Space**: capture once; with a result showing, press again to clear
- **Esc**: close the window. If click-through is on it exits that first; if the history panel is open it closes that; if scattered panes are showing it clears them
- **Hold Alt**: temporary click-through; clicks reach the program underneath, release to restore
- **Ctrl+H**: open / close recent translations
- **Double-click a scattered pane**: turn it into its own small window

### 6.4 Selection

- **CapsLock**: with "CapsLock Direct Mode" on under Settings → Selection, selecting text pops the translation up directly while the CapsLock light is on. Turn the light off for the normal flow.

## 7. Where your data lives, and backups

### 7.1 Two folders

Everything the app owns sits in two folders under the install folder; their locations are shown under Settings → Privacy → Data management, with buttons to open them:

- `data`: settings, history, favorites, translation cache, logs, auto-saved captions.
- `models`: downloaded and hand-placed models, see chapter 5.

If the install folder is not writable (for example under Program Files), the app uses the user profile folder instead, and Data management says so.

The common items in `data`:

- `config.json`: all settings. API keys are in there too, but encrypted; there is no plain text to read.
- `translation-data.enc`: history, favorites and statistics, encrypted.
- `doc-progress\`: progress of unfinished document translations, encrypted, deleted after 7 days.
- `cache\`: the translation cache, safe to clear at any time.
- `logs\`: logs, for troubleshooting.
- `listen\`: captions auto-saved by listen mode.

### 7.2 Backup and moving

- **Upgrading keeps your data**. Uninstalling asks first: keep it and both folders stay, ready for a reinstall; choose not to and they are deleted too.
- **Moving to another computer**: do not copy the `data` folder. History and API keys are encrypted with this computer's system key and cannot be opened elsewhere. Use the three exports instead:
- Settings → Privacy → Data management: "Export Migration Pack" writes a JSON file with settings, glossary, favorites and custom languages; "Import Migration Pack" on the new computer. API keys are not included and must be entered again.
- "Export" on the History page writes history to JSON; "Import" on the new computer.
- "Export Terms" on the Favorites page backs up the glossary on its own.
- **Models**: the `models` folder can be copied as a whole to the same location on the new computer to skip the downloads.
- **Reinstalling Windows on the same computer**: besides the exports above, you can also back up `data` and `models` as a whole; whether the encrypted parts open afterwards depends on the system key surviving, so the exported files are the reliable backup.

### 7.3 Cleaning up

- Settings → Privacy → Data management clears history, the cache, or all data.
- Settings → Privacy → Data management also cleans up folders left by older versions.
- Settings → About resets all settings (API keys are kept).
- Models you no longer need: click "Uninstall" on the matching settings page; hand-placed files can simply be deleted from the folder.

## 8. FAQ

Only how-to questions. For errors and connection problems, see the [FAQ on GitHub](https://github.com/Tianao0110/T-Translate/blob/main/docs/FAQ.md).

**How do I use it fully offline?**
Put the built-in model into the models folder (chapter 5), use a local OCR engine, then switch to "Offline" under Settings → Privacy. Translation, screenshot OCR, listen mode and read-aloud then all run on this computer.

**Which features need the internet?**
Google Translate and the other online sources, online OCR, the external speech service, model downloads, and checking for updates. Nothing else.

**What is the difference between the built-in model and LM Studio / Ollama?**
The built-in model is loaded by the app itself, with no other software. LM Studio and Ollama are servers you run yourself that the app connects to. The built-in model is the easy path; use LM Studio or Ollama when you want a bigger model.

**Why is there no "Summarize" button?**
Either the text is not long enough (the threshold is under Settings → AI Actions), or the current source cannot chat (any card marked "No AI actions" when expanded).

**How do I make a word always translate my way?**
Save it into the glossary (Favorites → Glossary). Later, when a translation still contains the original word, it is replaced with your rendering; when the model translated it another way, the main window shows a hint under the translation that you can apply with one click.

**The floating window covers what I want to click.**
Click the click-through button and clicks on the content area go to the program underneath; hold Alt for a moment of it.

**Which mode for video subtitles?**
Subtitles on screen: lay the floating window over the subtitle area and turn on auto refresh. Sound without subtitles: use listen mode in the floating window.

**I want screenshot results in the main window.**
Settings → Translation → Screenshot output, choose "Main Window".

**Should I turn on GPU acceleration?**
With a discrete graphics card, yes: Settings → Local model → Local engines → "Use the GPU". Each engine self-tests and stays on the CPU if it cannot use the GPU; nothing breaks.

**A shortcut clashes with another program.**
Settings → Appearance → Shortcuts, click the entry and press a new combination.

**Are my API keys safe?**
Keys are stored encrypted on this computer, never enter the migration pack, and are never sent to us. In offline mode they are not even decrypted.

**How do I take everything to another computer?**
See 7.2: export the migration pack, export history, copy the models folder. Do not copy the data folder.