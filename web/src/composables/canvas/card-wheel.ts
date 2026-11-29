// The wheel over a card body goes to the canvas until the body's content is picked. A body may
// decide instead by a rule of its own, as a terminal does for the program it runs: CardContent
// keeps that rule with its element, and the canvas asks the element under the wheel.
const rules = new WeakMap<Element, (event: WheelEvent) => boolean>()

export function setWheelRule(body: Element, rule: ((event: WheelEvent) => boolean) | undefined) {
  if (rule) rules.set(body, rule)
  else rules.delete(body)
}

export const wheelRule = (body: Element) => rules.get(body)
