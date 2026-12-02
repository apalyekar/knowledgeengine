import { createCn } from "cn/config";

/** Font size names from the type scale in app/globals.css, so they never merge away a text color. */
const TYPE_SCALE = ["overline", "caption", "dense", "body", "lead", "section", "page", "display"];

export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: TYPE_SCALE }] } },
});
