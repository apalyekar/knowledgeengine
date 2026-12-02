import { findDashes } from "@/scripts/lint-copy";

test("flags hyphen and dashes in JSX text and string literals", () => {
  expect(findDashes(`<p>Sign-in</p>`)).toHaveLength(1);
  expect(findDashes(`const t = "Ready – go"`)).toHaveLength(1);
  expect(findDashes(`const t = "Ready — go"`)).toHaveLength(1);
});

test("ignores classNames, imports, css vars and code identifiers", () => {
  expect(findDashes(`<div className="text-sm px-4" />`)).toHaveLength(0);
  expect(findDashes(`import x from "next/font-google"`)).toHaveLength(0);
  expect(findDashes(`const v = "var(--brand-500)"`)).toHaveLength(0);
});

test("ignores class lists in helpers and flags user facing props", () => {
  expect(findDashes(`const c = cn("flex items-center gap-2", x)`)).toHaveLength(0);
  expect(findDashes(`<Button title="Sign-in" />`)).toHaveLength(1);
  expect(findDashes(`<Button data-id="a-b c" />`)).toHaveLength(0);
});

test("flags bare separators and hyphens in JSX expression children", () => {
  expect(findDashes(`<p>{" - "}</p>`)).toHaveLength(1);
  expect(findDashes("<p>{`Hi ${x}-there`}</p>")).toHaveLength(1);
});

test("flags lowercase hyphenated prose outside props", () => {
  expect(findDashes(`toast("sign-in failed")`)).toHaveLength(1);
  expect(findDashes(`const c = "flex items-center gap-2"`)).toHaveLength(0);
  expect(findDashes(`const h = "text/event-stream; charset=utf-8"`)).toHaveLength(0);
});

test("treats copy property values as strict", () => {
  expect(findDashes(`const a = {title: "Sign-in"}`)).toHaveLength(1);
  expect(findDashes(`const a = {message: "Try-again"}`)).toHaveLength(1);
  expect(findDashes(`const a = {kind: "sign-in"}`)).toHaveLength(0);
});

test("applies strictly to lowercase hyphenated copy", () => {
  expect(findDashes(`<h1>sign-in</h1>`)).toHaveLength(1);
  expect(findDashes(`const o = {label: "e-mail"}`)).toHaveLength(1);
  expect(findDashes(`<Button title="well-known" />`)).toHaveLength(1);
  expect(findDashes(`<div className="px-4" />`)).toHaveLength(0);
  expect(findDashes(`const k = {kind: "sign-in"}`)).toHaveLength(0);
});

test("honours the copy-lint-ignore comment on the same or previous line", () => {
  expect(findDashes(`const o = {label: "e-mail"} // copy-lint-ignore`)).toHaveLength(0);
  expect(findDashes(`// copy-lint-ignore\nconst o = {label: "e-mail"}`)).toHaveLength(0);
  expect(findDashes(`{/* copy-lint-ignore */}\n<h1>sign-in</h1>`)).toHaveLength(0);
  expect(findDashes(`const a = 1\n\nconst o = {label: "e-mail"}`)).toHaveLength(1);
});
