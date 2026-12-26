import { expect, it } from "vitest";
import { centred, drag, move } from "../src/crop";

it("starts with the largest centred box of the right shape", () => {
  expect(centred(null)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  // A square from a picture twice as wide as it is tall.
  expect(centred(0.5)).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
  expect(centred(4)).toEqual({ x: 0, y: 0.375, w: 1, h: 0.25 });
});

it("keeps the box inside the picture", () => {
  const box = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
  expect(move(box, 5, -5)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
  expect(drag(box, false, false, 9, 9, null, 0.1)).toEqual({ x: 0.2, y: 0.2, w: 0.8, h: 0.8 });
  const small = drag(box, true, true, 9, 9, null, 0.1);
  expect(small.x + small.w).toBeCloseTo(0.7);
  expect(small.w).toBeCloseTo(0.1);
});

it("keeps its shape and the opposite corner when that's locked", () => {
  const box = { x: 0.25, y: 0, w: 0.5, h: 1 };
  const next = drag(box, true, false, 0.1, -0.4, 0.5, 0.05);
  expect(next.w / next.h).toBeCloseTo(0.5);
  expect(next.x + next.w).toBeCloseTo(0.75);
  const grown = drag({ x: 0.5, y: 0.5, w: 0.1, h: 0.2 }, false, false, 1, 1, 0.5, 0.05);
  expect(grown).toEqual({ x: 0.5, y: 0.5, w: 0.25, h: 0.5 });
});
