// A picture's path in a terminal's text, under a finger (screens/terminal.js: a tap on it shows the picture). The
// desktop makes such a path a link of xterm's (src/workspace-ui.js); here the touches are the screen's own, so the tap
// is looked up: the cell under it, the line that cell is part of, the pictures' paths in the line. What a path is,
// how a wrapped line is read and which whole paths a short one may mean is the desktop's, shared
// (src/shared/term-links.js) - the terminal is drawn at the host's size here, so its rows are the same rows.
// No DOM here: scripts/test-mobile-pictures.js runs it with a terminal of xterm's that is never opened.
import { findImagePaths, imageCandidates, readTermLine, readTermNear, TERM_IMAGE_ABSENT } from "../../src/shared/term-links.js";
import { failure } from "./files.js";

// The picture's path at a cell. pos: { col, row } as select.cellAt gives it (col from 0, row a line of the buffer).
// reach: how many cells beside the path, in its row, still count - a fingertip is wider than a cell, and what it
// misses by a little is the path's last letter. -> { path, near, own } or null: the path as the text has it, the
// lines around (the nearest first) and the path's own line without it - what imageCandidates takes.
export function pictureAt(term, pos, reach = 0) {
  const line = readTermLine(term, pos.row);
  let best = null;
  for (const found of findImagePaths(line.text)) {
    for (let i = found.start; i < found.end; i++) {
      const cell = line.cells[i];
      if (!cell || cell.y !== pos.row + 1) continue;
      const col = pos.col + 1, away = col < cell.x ? cell.x - col : col > cell.end ? col - cell.end : 0;
      if (away <= reach && (!best || away < best.away)) best = { away, found };
    }
  }
  if (!best) return null;
  const { found } = best;
  return { path: found.path, near: readTermNear(term, line.first, line.last), own: `${line.text.slice(0, found.start)} ${line.text.slice(found.end)}` };
}

// The whole paths a path of the text may mean on the terminal's computer, the likeliest first (imageCandidates).
export const candidates = (hit, cwd) => imageCandidates(hit.path, cwd || "", hit.near, hit.own);

// Which of the paths is a file there: they are asked about one after another, and none after the first that is one -
// a question about a drive that is gone is answered late. stat(path) -> the entry ({ dir, size }), or it rejects with
// the computer's code. stale(): the user went on meanwhile - nothing more is asked ("cancelled").
// -> { path, size }, or null when none of them is a file. A failure that is no "not there" (offline, a computer
// without "Files") is thrown as it is: the same would come for every other path.
export async function locate(paths, stat, stale = () => false) {
  for (const path of paths) {
    let entry = null;
    try {
      entry = await stat(path);
    } catch (e) {
      if (stale()) throw failure("cancelled");
      if (!TERM_IMAGE_ABSENT.has(e?.code)) throw e;
    }
    if (stale()) throw failure("cancelled");
    if (entry && !entry.dir) return { path, size: Number(entry.size) || 0 };
  }
  return null;
}
