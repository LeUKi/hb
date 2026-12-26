// How wide a text is without measuring it: a list decides what fits a line
// before it is laid out, and no row of a long one measures itself.

const wide =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;

/** In half-width characters: 汉字, 全角 and emoji are two each. */
export function textWidth(text: string) {
  let width = 0;
  for (const character of text) width += wide.test(character) ? 2 : 1;
  return width;
}
