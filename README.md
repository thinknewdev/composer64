<p align="center"><img src="docs/media/icon.png" width="128" alt=""></p>
<h1 align="center">Composer 64</h1>
<p align="center"><b>Write real Commodore 64 music on your Mac, Windows or Linux computer.</b><br>
Play it on a piano, draw it on a grid, and export a file that runs on a C64 from 1982.</p>

<p align="center">
<a href="https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Mac.zip"><b>Download for Mac</b></a> &nbsp;·&nbsp;
<a href="https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Windows.zip"><b>Download for Windows</b></a> &nbsp;·&nbsp;
<a href="https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Linux-x64.tar.gz"><b>Download for Linux</b></a>
</p>

![Composer 64 playing a song: notes scroll by on the grid and the piano keys light up](docs/media/composer64.gif)

<p align="center"><a href="docs/media/rooftop-run.mp4">Watch it with sound</a> (54 seconds)</p>

The Commodore 64 made all its music with one chip, the SID, and that chip can only play **three notes at a time**. Composer 64 gives you those three voices, the drum tricks and fast chords that composers used to make them sound like a whole band, and a player that sounds here the way it will sound there.

You don't need to know hex, trackers or assembly.

## What you can do

- **Play it.** Click the on-screen piano, use your computer's letter keys, or plug in a MIDI keyboard. Press Record and your notes land on the grid, in time.
- **Draw it.** Click to add a note, drag to move or stretch it. Pick a key and scale, and wrong notes jump to right ones.
- **Shape the sound.** 21 ready-made sounds, from round bass to laser zap. Drag the loudness curve, change the wave, add vibrato, sweep the filter.
- **Use chords on one voice.** Press one key and hear the whole chord, as the C64's famous fast arpeggio.
- **Choose your chip.** The warm 6581 or the clear 8580, for PAL or NTSC machines.
- **Bring a MIDI file.** It is fitted onto bass, chords and melody for you.
- **Send it to a real C64.** With a C64 Ultimate on your network, press *Play on my C64* and it starts there.
- **Lose nothing.** Songs save themselves, and the last 10 versions are kept.

| Shape a sound | Build chords |
|---|---|
| ![The sound panel with the loudness curve and wave shapes](docs/media/sound.png) | ![The chords panel](docs/media/chords.png) |

## From your computer to a C64

Export makes a program you can load and run on a Commodore 64. This is one of the example songs, running on an emulated one:

<p align="center"><img src="docs/media/c64.png" width="576" alt="A Commodore 64 screen showing the song title, author, bar counter and a bar for each of the three voices"></p>

| File | What it is for |
|---|---|
| `.prg` | A C64 program with the screen above. Load it and type `RUN`. |
| `.sid` | For SID players and SID collections |
| `.asm`, `.bin` | The music data and player, to put into your own C64 game |
| `.wav`, `.mp3` | Normal audio, for everywhere else |

<p align="center"><img src="docs/media/export.png" width="720" alt="The export window with the file types"></p>

Making a game? Leave voice 3 free and your sound effects never cut the melody.

## Install

| | Download | Then |
|---|---|---|
| **Mac** (macOS 12 or later, Apple silicon and Intel) | [Composer64-Mac.zip](https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Mac.zip) | Open the zip, drag Composer 64 to Applications, open it. |
| **Windows** (10 or 11, 64-bit) | [Composer64-Windows.zip](https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Windows.zip) | Right-click the zip, **Extract All**, open `Composer 64.exe`. |
| **Linux** (64-bit PC) | [Composer64-Linux-x64.tar.gz](https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Linux-x64.tar.gz) | Unpack it and run `./composer64`. |
| **Linux** (ARM, such as a 64-bit Raspberry Pi) | [Composer64-Linux-arm64.tar.gz](https://github.com/thinknewdev/composer64/releases/latest/download/Composer64-Linux-arm64.tar.gz) | Unpack it and run `./composer64`. |

- **Windows may warn you** that it does not know this app, because the Windows version is not signed. Choose **More info**, then **Run anyway**.
- On Windows and Linux the window is drawn by Chrome, Edge, Chromium or Brave. Windows already has Edge. With none of them it opens as a tab in your normal browser.
- Linux needs a system from about 2022 or later (Ubuntu 22.04, Debian 12, Fedora 36).
- Exporting `.mp3` needs the free program [ffmpeg](https://ffmpeg.org). Everything else is included.

## Your first tune in two minutes

1. Open the app. A short walkthrough shows you around.
2. Press **Songs**, then **Example songs**, and open *Rooftop Run*. Press Space to hear it.
3. Press **M** next to a track to silence it, and hear what each voice does.
4. Press **Songs**, then **New song**. Draw a bass line, then play a melody over it.
5. Press **Export**.

The [help page](docs/HELP.md) has every key and button on one page. It is also in the app, behind the **?**.

## Does it really sound like a C64?

Your exported file carries a player written in 6502 code. The window runs the same player, rewritten in JavaScript, and a test proves the two match: both play every example song from start to end, twice, on PAL and NTSC, and every value sent to the SID chip is compared.

**692,596 writes to the chip compared. 0 different.**

The chip itself is simulated, so the very last bit of character still belongs to the real thing. No two real SID chips sound quite the same either.

## Everything stays on your computer

There is no account and nothing is uploaded. Songs are plain files in `Music/Composer 64`.

## Run it from the source

You need Python 3.9 or later and [64tass](https://tass64.sourceforge.net) for the C64 exports.

```sh
git clone https://github.com/thinknewdev/composer64.git
cd composer64
python3 server.py --app
```

| Folder | What is in it |
|---|---|
| `web/` | The window, and the sound engine in `web/engine/` |
| `server.py` | The small local helper: songs, exports, MIDI import, sending to a C64 |
| `c64/` | The player in 6502 assembly (`music.asm`), the song screen (`show.asm`) and the exporter |
| `mac/` | The Mac window |
| `packaging/` | How the downloads are built |
| `tests/` | The tests, which also run on each finished Windows and Linux download |

```sh
node tests/sound_examples.mjs              # the sound proof
python3 tests/window_server_test.py        # songs, versions, exports, security
npm install && node tests/window_e2e.mjs   # the window, in a hidden Chrome
```

## Free to use, for anything

Composer 64 is open source under the [MIT licence](LICENSE). Use it, change it, share it, build on it.

**The music you make is yours.** Every exported file contains our small C64 music player, and you may use it in your songs, demos and games, free or for sale, without asking and without crediting us.

## Thanks

C64 files are assembled by [64tass](https://tass64.sourceforge.net), which comes with the downloads under the GPL. Its licence is in the `licenses` folder and its source is on the [download page](https://github.com/thinknewdev/composer64/releases/latest).

Made by [Think New Games](https://thinknewgames.com). Found a problem or made a tune? [Open an issue](https://github.com/thinknewdev/composer64/issues), we would love to hear it.
