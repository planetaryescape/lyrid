import { dice } from "./heap";
import { titles } from "./titles";

const wrap = (brush: CanvasRenderingContext2D, text: string, width: number) => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const longer = line ? `${line} ${word}` : word;
    if (line && brush.measureText(longer).width > width) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  lines.push(line);
  return lines;
};

export const BLANK = 31;

export const typeset = (size: number) => {
  const sheet = document.createElement("canvas");
  sheet.width = size;
  sheet.height = size / 2 / 0.7072;
  const brush = sheet.getContext("2d");
  if (!brush) throw new Error("Could not draw the pages");
  const width = sheet.width / 8;
  const height = sheet.height / 4;
  const roll = dice(3);
  brush.fillStyle = "#000";
  brush.fillRect(0, 0, sheet.width, sheet.height);
  for (let page = 0; page < 32; page++) {
    const left = (page % 8) * width + width * 0.12;
    const top = Math.floor(page / 8) * height;
    const measure = width * 0.76;
    let y = top + height * 0.13;
    if (page !== BLANK) {
      brush.fillStyle = "#fff";
      brush.font = `500 ${width * 0.092}px Newsreader, Georgia, serif`;
      for (const line of wrap(brush, titles[page] ?? "", measure)) {
        brush.fillText(line, left, y);
        y += width * 0.1;
      }
      brush.fillStyle = "#777";
      brush.fillRect(left, y - width * 0.03, measure * 0.42, width * 0.014);
      y += width * 0.07;
    } else y = top + height * 0.62;
    brush.fillStyle = page === BLANK ? "#2c2c2c" : "#8a8a8a";
    let left_ = 3 + Math.floor(roll() * 4);
    while (y < top + height * (page === BLANK ? 0.82 : 0.9)) {
      const last = left_ === 0;
      brush.fillRect(
        left,
        y,
        measure * (last ? 0.3 + roll() * 0.4 : 0.95 + roll() * 0.05),
        width * 0.013,
      );
      y += width * (last ? 0.062 : 0.036);
      left_ = last ? 3 + Math.floor(roll() * 5) : left_ - 1;
    }
  }
  return sheet;
};
