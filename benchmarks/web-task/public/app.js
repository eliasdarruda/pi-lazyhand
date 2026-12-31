import { formatStart } from "./format.js";
import { summarise } from "./summary.js";

const list = document.querySelector("#slots");
const status = document.querySelector("#status");
const indoor = document.querySelector("#indoor");
const slots = await (await fetch("/api/slots")).json();

function render() {
  const shown = slots.filter(slot => !indoor.checked || slot.indoor);
  list.innerHTML = shown
    .map(
      slot => `<li data-slot="${slot.id}"><strong>${slot.court}</strong>
        <time datetime="${slot.startsAt}">${formatStart(slot)}</time>
        <button class="book">Book</button></li>`,
    )
    .join("");
}

async function book(event) {
  const slotId = event.currentTarget.closest("li").dataset.slot;
  const response = await fetch("/api/bookings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId }),
  });
  status.textContent = response.ok ? `Booked ${slotId}` : "Booking failed";
}

render();
for (const button of document.querySelectorAll(".book")) button.addEventListener("click", book);
indoor.addEventListener("change", render);

document.querySelector("#summarise").addEventListener("click", async () => {
  const output = document.querySelector("#summary");
  output.textContent = "Working...";
  try {
    output.textContent = await summarise(slots);
  } catch (error) {
    output.textContent = `Could not summarise: ${error.message}`;
  }
});
