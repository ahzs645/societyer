import { expect, type Locator } from "@playwright/test";

/** Keep related controls side by side without sacrificing usable touch targets. */
export async function expectSharedRow(controls: Locator, count: number) {
  await expect(controls).toHaveCount(count);
  await expect.poll(() => controls.evaluateAll(elements => {
    const boxes = elements.map(el => el.getBoundingClientRect());
    const height = matchMedia("(pointer: coarse), (max-width: 760px)").matches ? 40 : 32;
    const center = boxes[0].top + boxes[0].height / 2;
    return boxes.every((box, i) =>
      box.width >= height && box.height >= height && box.left >= 0 && box.right <= innerWidth + 1 &&
      Math.abs(box.top + box.height / 2 - center) <= 1 &&
      (i === 0 || box.left >= boxes[i - 1].right)
    );
  })).toBe(true);
}
