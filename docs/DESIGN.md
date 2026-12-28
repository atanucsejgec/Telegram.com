# Design: Telegram Drive

Idea: Telegram stores every file in pieces of 512 KB, so pieces are what this drive draws with.
Visitor and main job: the owner of the files, who comes to put a file in or to get one out.
Signature: squares. A transfer lights up square by square, a file without a picture shows its extension above a
stack of squares, the storage box and the storage page show what the drive consists of, and the logo is put
together from squares while the drive opens. On a phone the squares keep their size and there are fewer per row.
Assumptions: chosen without asking the owner. Their logo, Telegram blue and both typefaces stay.

## Type
Display: Bricolage Grotesque, 600 to 700 | voice: sturdy, a little playful, like a label on a box
Text: Instrument Sans, 400 to 600. Numbers are tabular. Code: the system's monospace face
Scale: 12, 13, 14 (base), 16, 20, 26, 44 px

## Colour
All values are in `css/tokens.css`, made with a generator and checked for contrast in light and dark.
| Token | From (real thing) | Job |
|---|---|---|
| `--bg-frame`, `--bg-page`, `--bg-card`, `--bg-fill` | greys that lean to the logo's dark disc | sidebar and top bar, work area, cards and dialogs, quiet buttons |
| `--accent` | Telegram blue, as in the logo | the one main action, what is selected, progress |
| `--chart-1` to `--chart-7` | one tone per kind of file | squares and extensions, always beside the word |
| folder colours | chosen by the owner for each folder | the folder's icon only |

## Space and shape
Steps: 4, 8, 12, 16, 24, 32 px. Squares: 6 px with 2 px between them.
Corners: squares 1.5 px, fields and buttons 8 px, tiles 10 px, dialogs 14 px. The larger the thing, the rounder.
Layers separate by tone, and by a line where two things touch. Only what floats has a shadow.

## Signed-in screen
Question the first view answers: where is my file?
The one main action: Upload. When a dialog opens it becomes the dialog's own action.
Places in the menu: My Drive, Recent, Starred; Images, Videos, Audio, Documents; Drive All Files, Chats & Channels;
Storage Analytics, Trash.
The chart made of the subject: the storage page, where 200 squares stand for everything that is stored.
Statuses: a clock while something waits, one tick when a file has arrived in Telegram, two ticks when the drive is
saved. That is how Telegram itself marks messages. Problems have a triangle, a word and an action.

## Motion
Main moment: the logo puts itself together while the drive opens, as far as the drive really is.
Small answers: 120 to 220 ms for menus, dialogs, panels and selection.
Calm version: without motion the squares are simply there.

## Pictures and icons
Phosphor Icons, regular weight, filled for the current place and for stars. Previews are cropped to 4:3.

## Phone
The sidebar becomes a drawer, Upload a round button at the bottom, menus and dialogs come from below, and the
messenger shows either the list or one chat. A tap opens, a long press selects.

## Kept on purpose
Lines for `check_design.py`, a tool that asks about common habits of generated designs.

- keep: violet because it is the chart colour of documents, one of seven for the kinds of file; the accent is Telegram's blue
- keep: cream because it is the pale ground of warnings only, never of a page
- keep: three-cards because it is the album of a chat message, which Telegram also shows three pictures wide
- keep: all-centred because these are icons in buttons, dates between messages and empty places, not blocks of text
- keep: one-radius because corners grow with the thing: 2 px for a piece, 6 for a picture, 8 for a button, 10 to 14 for cards and panels
