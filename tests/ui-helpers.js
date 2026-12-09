// Shared by the Obsidian regression suite and the README recorder.
const ui = (() => {
  const center = element => {
    const box = element.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const clickContext = (element, x, y) => element.dispatchEvent(
    new MouseEvent("contextmenu", { button: 2, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  const until = async (condition, message) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const value = condition();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(message);
  };
  const menuItem = text => until(() => [...document.querySelectorAll(".menu-item")]
    .find(element => element.textContent.trim() === text), "Missing menu item " + text);
  return { center, clickContext, until, menuItem };
})();

