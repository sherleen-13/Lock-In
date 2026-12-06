// Lock In – home, list page, task page. Everything auto-saves to localStorage.
const STORE_KEY = "lockin-v1";
const COLORS = ["blue", "purple", "teal", "orange", "pink", "red"];
const CHART = [
  "#d572db",
  "#63a9ea",
  "#dc5b59",
  "#57b7a9",
  "#726ee0",
  "#ec9a45",
];
const PRIOS = ["", "red", "orange", "teal"];
const MAX_FILE = 30 * 1024 * 1024; // 30 MB per file (files live in the browser's IndexedDB, not localStorage)

// Paste your Canvas link here (e.g. "https://canvas.yourschool.edu") – every Canvas logo will use it
const CANVAS_URL = "";

const $ = (id) => document.getElementById(id);

let state = load();
let currentListId = null; // list page open
let currentTaskId = null; // task page open
let dialogMode = "list"; // "list" | "task" | "criterion"
let draft = null; // item being edited in the details popup
let draftSaved = false;
let newFileIds = new Set(); // files attached during this popup session
let origFileIds = []; // files the item already had when the popup opened

function load() {
  const empty = {
    lists: [],
    tasks: [],
    listTasks: [],
    items: [],
    criteria: [],
  };
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.lists) && Array.isArray(s.tasks))
      return { ...empty, ...s };
  } catch (err) {
    /* storage unavailable or corrupt: start empty */
  }
  return empty;
}

/* ---------- Completed tasks fade out of the sidebar 1 day after being finished ---------- */
const DAY = 86400000;
const stillShown = (rec) => !!rec.doneAt && Date.now() - rec.doneAt < DAY;
// Use this whenever a task is ticked / un-ticked so the finish time is remembered
function setDone(rec, done) {
  if (!!rec.done === done) return;
  rec.done = done;
  if (done) rec.doneAt = Date.now();
  else delete rec.doneAt;
}
// Tasks finished before this feature existed get their 1 day starting now
function stampLegacyDone() {
  let changed = false;
  [...state.items, ...state.tasks].forEach((r) => {
    if (r.done && !r.doneAt) {
      r.doneAt = Date.now();
      changed = true;
    }
  });
  if (changed) save();
}
let expiryTimer;

let savedTimer;
function flashSaved(ok) {
  const el = $("saved");
  el.textContent = ok
    ? "Saved ✓"
    : "Couldn't save – browser storage is full or off";
  el.classList.add("show");
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => el.classList.remove("show"), ok ? 1500 : 5000);
}
function save() {
  let ok = true;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (err) {
    ok = false;
  }
  flashSaved(ok);
}

const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const fmtDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
};
const daysUntil = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - t) / 86400000);
};

const fmtTime = (t) => {
  const [h, m] = t.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
};

/* ---------- File storage (IndexedDB: much bigger than localStorage) ---------- */
let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB)
        return reject(new Error("IndexedDB not available"));
      const req = indexedDB.open("lockin-files", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
async function fileTx(mode, run) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction("files", mode);
    const req = run(t.objectStore("files"));
    t.oncomplete = () => resolve(req.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}
const putFile = (id, blob) => fileTx("readwrite", (s) => s.put(blob, id));
const getFile = (id) => fileTx("readonly", (s) => s.get(id));
const deleteFile = (id) =>
  fileTx("readwrite", (s) => s.delete(id)).catch(() => {});

// Files saved by the older version (inside localStorage) are moved over once
async function migrateLegacyFiles() {
  let changed = false;
  for (const item of state.items) {
    for (const [i, f] of (item.files || []).entries()) {
      if (!f.data) continue;
      try {
        const blob = await (await fetch(f.data)).blob();
        const id = uid();
        await putFile(id, blob);
        item.files[i] = {
          id,
          name: f.name,
          type: f.type || blob.type,
          size: blob.size,
        };
        changed = true;
      } catch (err) {
        /* leave it as it was */
      }
    }
  }
  if (changed) save();
}

const fmtSize = (n) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + " MB"
    : Math.max(1, Math.round(n / 1024)) + " KB";

/* ---------- Shared bits ---------- */
function makeTile(name, color, id) {
  const tile = document.createElement("button");
  tile.type = "button";
  tile.className = `tile ${color}`;
  tile.title = name;
  if (id) tile.dataset.id = id;
  const span = document.createElement("span");
  span.textContent = name;
  tile.appendChild(span);
  return tile;
}

const rowLabel = (text, done) =>
  `Mark ${text} as ${done ? "incomplete" : "complete"}`;

// White row with a circle button (sidebar tasks and detail-panel items)
function makeRow({ id, text, done }) {
  const li = document.createElement("li");
  li.className = "task" + (done ? " done" : "");
  li.dataset.id = id;

  const dot = document.createElement("button");
  dot.className = "dot";
  dot.type = "button";
  dot.setAttribute("aria-label", rowLabel(text, done));

  const label = document.createElement("span");
  label.className = "label";
  label.textContent = text;
  label.title = text;

  li.append(dot, label);
  return li;
}

function fillTimeline(ol, entries, clickable = false) {
  ol.replaceChildren();
  entries
    .filter((e) => e.deadline)
    .sort((a, b) => a.deadline.localeCompare(b.deadline))
    .forEach((e) => {
      const li = document.createElement("li");
      const name = e.name || e.title;
      li.textContent = Number(e.deadline.slice(8, 10)); // day of month
      li.title = `${name} – ${e.deadline}`;
      if (clickable) {
        // chip opens that task's details
        li.dataset.id = e.id;
        li.tabIndex = 0;
        li.setAttribute("role", "button");
        li.setAttribute(
          "aria-label",
          `Open ${name}, due ${fmtDate(e.deadline)}`,
        );
      }
      ol.appendChild(li);
    });
  return ol.children.length;
}

/* ---------- Home: sidebar "Today's Task" ---------- */
const WEEK = 7;
// red = due today (or overdue), orange = under 3 days, teal = under 7 days
const dueColor = (n) => (n < 1 ? "red" : n < 3 ? "orange" : "teal");

function renderSidebar() {
  const todo = $("today-list");
  const done = $("done-list");
  todo.replaceChildren();
  done.replaceChildren();

  const row = (kind, id, text, isDone) => {
    const li = makeRow({ id, text, done: isDone });
    li.dataset.kind = kind;
    if (kind === "item") {
      const label = li.querySelector(".label");
      label.tabIndex = 0;
      label.setAttribute("role", "button");
      label.title = "Open details";
    }
    return li;
  };

  const dated = state.items
    .filter((i) => i.deadline && state.listTasks.some((t) => t.id === i.taskId))
    .map((item) => ({ item, n: daysUntil(item.deadline) }))
    .sort((a, b) => a.item.deadline.localeCompare(b.item.deadline));

  // This week: unfinished tasks due within 7 days, with a colour circle for urgency
  dated
    .filter((x) => !x.item.done && x.n < WEEK)
    .forEach(({ item, n }) => {
      const li = row("item", item.id, item.title, false);
      const dot = document.createElement("span");
      dot.className = "prio " + dueColor(n);
      li.appendChild(dot);
      todo.appendChild(li);
    });
  // quick-added tasks have no deadline, so no colour circle
  state.tasks
    .filter((t) => !t.done)
    .forEach((t) => todo.appendChild(row("task", t.id, t.text, false)));

  // Completed: shown for 1 day after finishing; click the circle again to bring it back
  const recent = [
    ...state.items
      .filter(
        (i) =>
          i.done &&
          stillShown(i) &&
          state.listTasks.some((t) => t.id === i.taskId),
      )
      .map((r) => ({ kind: "item", r, text: r.title })),
    ...state.tasks
      .filter((t) => t.done && stillShown(t))
      .map((r) => ({ kind: "task", r, text: r.text })),
  ].sort((a, b) => a.r.doneAt - b.r.doneAt);
  recent.forEach(({ kind, r, text }) =>
    done.appendChild(row(kind, r.id, text, true)),
  );

  // Quick-added tasks have no other home, so once their day is up they are removed
  const before = state.tasks.length;
  state.tasks = state.tasks.filter((t) => !t.done || stillShown(t));
  if (state.tasks.length !== before) save();

  // Re-draw the moment the next completed task runs out of time
  clearTimeout(expiryTimer);
  if (recent.length) {
    const next = Math.min(...recent.map((x) => x.r.doneAt + DAY - Date.now()));
    expiryTimer = setTimeout(renderSidebar, Math.max(1000, next + 500));
  }
}

$("task-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("task-input");
  const text = input.value.trim();
  if (!text) return;
  const task = { id: uid(), text, done: false };
  state.tasks.push(task);
  save();
  renderSidebar();
  input.value = "";
});

$("sidebar-tasks").addEventListener("click", (e) => {
  const li = e.target.closest(".task");
  if (!li) return;
  const isItem = li.dataset.kind === "item";
  const rec = (isItem ? state.items : state.tasks).find(
    (t) => t.id === li.dataset.id,
  );
  if (!rec) return;
  if (!e.target.closest(".dot")) {
    if (isItem) openItemDialog(rec); // click the name to see the task's details
    return;
  }
  setDone(rec, !rec.done);
  save();
  renderSidebar();
  if (isItem) renderHomeTimeline(); // finished tasks leave the deadline timeline
});
$("sidebar-tasks").addEventListener("keydown", (e) => {
  if (
    (e.key === "Enter" || e.key === " ") &&
    e.target.matches(".task .label")
  ) {
    e.preventDefault();
    const li = e.target.closest(".task");
    const item =
      li.dataset.kind === "item" &&
      state.items.find((i) => i.id === li.dataset.id);
    if (item) openItemDialog(item);
  }
});

/* ---------- Home: lists + deadline timeline ---------- */
const addListEl = (l) =>
  $("todo-grid").appendChild(makeTile(l.name, l.color, l.id));

function renderHomeTimeline() {
  const dates = [
    ...new Set(
      state.items
        .filter(
          (i) =>
            !i.done &&
            i.deadline &&
            state.listTasks.some((t) => t.id === i.taskId),
        )
        .map((i) => i.deadline),
    ),
  ].sort();

  const ol = $("timeline-list");
  ol.replaceChildren();
  dates.forEach((d) => {
    const li = document.createElement("li");
    li.textContent = Number(d.slice(8, 10)); // day of month
    li.dataset.date = d;
    li.title = fmtDate(d);
    li.tabIndex = 0;
    li.setAttribute("role", "button");
    li.setAttribute("aria-haspopup", "listbox");
    li.setAttribute("aria-label", `${fmtDate(d)} – choose a task`);
    ol.appendChild(li);
  });
  $("timeline").hidden = dates.length === 0;
  closeDateMenu();
}

/* Click a date: a dropdown lists the tasks due that day */
const dateMenu = $("date-menu");
let menuAnchor = null;
let menuItems = [];
let menuActive = 0;

function closeDateMenu() {
  dateMenu.hidden = true;
  if (menuAnchor) menuAnchor.removeAttribute("aria-expanded");
  menuAnchor = null;
}

function markMenu() {
  dateMenu.querySelectorAll("li").forEach((li, i) => {
    li.classList.toggle("active", i === menuActive);
    li.setAttribute("aria-selected", String(i === menuActive));
  });
}

function openDateMenu(chip) {
  const date = chip.dataset.date;
  menuItems = state.items
    .filter((i) => !i.done && i.deadline === date)
    .flatMap((item) => {
      const task = state.listTasks.find((t) => t.id === item.taskId);
      if (!task) return [];
      const list = state.lists.find((l) => l.id === task.listId);
      return [
        {
          item,
          task,
          ctx: [item.time && fmtTime(item.time), task.title, list && list.name]
            .filter(Boolean)
            .join(" · "),
        },
      ];
    });
  if (!menuItems.length) return;

  closeDateMenu();
  menuAnchor = chip;
  chip.setAttribute("aria-expanded", "true");
  menuActive = 0;

  dateMenu.replaceChildren();
  menuItems.forEach((m, i) => {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.dataset.index = i;
    const name = document.createElement("strong");
    name.textContent = m.item.title;
    const ctx = document.createElement("small");
    ctx.textContent = m.ctx;
    li.append(name, ctx);
    dateMenu.appendChild(li);
  });
  markMenu();

  dateMenu.hidden = false;
  const sec = $("timeline").getBoundingClientRect();
  const r = chip.getBoundingClientRect();
  // show below the date, centred under it (kept inside the timeline's width)
  const w = dateMenu.offsetWidth;
  let left = r.left - sec.left + r.width / 2 - w / 2;
  left = Math.min(Math.max(0, left), Math.max(0, sec.width - w));
  dateMenu.style.left = left + "px";
  dateMenu.style.top = r.bottom - sec.top + 14 + "px";
}

function chooseFromMenu(i) {
  const m = menuItems[i];
  if (!m) return;
  closeDateMenu();
  openItemDialog(m.item); // pops up the task's details right here on the home page
}

$("timeline-list").addEventListener("click", (e) => {
  const chip = e.target.closest("li[data-date]");
  if (!chip) return;
  if (chip !== menuAnchor) openDateMenu(chip); // hover already opens it; click keeps it open (touch)
});

/* Hover a date to open its dropdown; leaving the date and the menu closes it */
let menuCloseTimer;
const cancelMenuClose = () => clearTimeout(menuCloseTimer);
const scheduleMenuClose = () => {
  cancelMenuClose();
  menuCloseTimer = setTimeout(closeDateMenu, 200);
};
$("timeline-list").addEventListener("mouseover", (e) => {
  const chip = e.target.closest("li[data-date]");
  if (!chip) return;
  cancelMenuClose();
  if (chip !== menuAnchor) openDateMenu(chip);
});
$("timeline-list").addEventListener("mouseout", (e) => {
  if (e.target.closest("li[data-date]")) scheduleMenuClose();
});
dateMenu.addEventListener("mouseenter", cancelMenuClose);
dateMenu.addEventListener("mouseleave", scheduleMenuClose);
$("timeline-list").addEventListener("keydown", (e) => {
  const chip = e.target.closest("li[data-date]");
  if (!chip) return;
  const open = !dateMenu.hidden && menuAnchor === chip;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    if (open) chooseFromMenu(menuActive);
    else openDateMenu(chip);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!open) {
      openDateMenu(chip);
      return;
    }
    menuActive =
      (menuActive + (e.key === "ArrowDown" ? 1 : -1) + menuItems.length) %
      menuItems.length;
    markMenu();
  } else if (e.key === "Escape") {
    closeDateMenu();
  }
});
dateMenu.addEventListener("mouseover", (e) => {
  const li = e.target.closest("li");
  if (li) {
    menuActive = Number(li.dataset.index);
    markMenu();
  }
});
dateMenu.addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (li) chooseFromMenu(Number(li.dataset.index));
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#date-menu") && !e.target.closest("#timeline-list li"))
    closeDateMenu();
});
window.addEventListener("resize", closeDateMenu);

/* Click a list to open it; double-click it for a Rename / Delete menu over it */
const listMenu = document.createElement("div");
listMenu.className = "list-menu";
listMenu.setAttribute("role", "menu");
listMenu.hidden = true;
listMenu.innerHTML =
  '<button type="button" role="menuitem" data-act="rename">Rename</button>' +
  '<button type="button" role="menuitem" data-act="delete" class="danger">Delete</button>';
$("todo-grid").appendChild(listMenu);

let listMenuId = null;
let renameId = null;
let listClickTimer;

function closeListMenu() {
  listMenu.hidden = true;
  listMenuId = null;
}

function openListMenu(tile) {
  listMenuId = tile.dataset.id;
  listMenu.hidden = false;
  const w = Math.round(tile.offsetWidth * 0.72); // a bit narrower and taller than the tile
  listMenu.style.width = w + "px";
  listMenu.style.minHeight = tile.offsetHeight + 28 + "px";
  listMenu.style.left = tile.offsetLeft + (tile.offsetWidth - w) / 2 + "px";
  listMenu.style.top = tile.offsetTop - 14 + "px";
}

function deleteList(id) {
  const list = state.lists.find((l) => l.id === id);
  if (!list) return;
  if (!confirm(`Delete "${list.name}" and everything inside it?`)) return;
  const taskIds = state.listTasks
    .filter((t) => t.listId === id)
    .map((t) => t.id);
  state.items
    .filter((i) => taskIds.includes(i.taskId))
    .forEach((i) => (i.files || []).forEach((f) => f.id && deleteFile(f.id)));
  state.items = state.items.filter((i) => !taskIds.includes(i.taskId));
  state.criteria = state.criteria.filter((c) => !taskIds.includes(c.taskId));
  state.listTasks = state.listTasks.filter((t) => t.listId !== id);
  state.lists = state.lists.filter((l) => l.id !== id);
  const tile = $("todo-grid").querySelector(`.tile[data-id="${id}"]`);
  if (tile) tile.remove();
  renderHomeTimeline();
  renderSidebar();
  save();
}

$("todo-grid").addEventListener("click", (e) => {
  const tile = e.target.closest(".tile:not(.add)");
  if (!tile) return;
  clearTimeout(listClickTimer);
  if (e.detail > 1) return; // part of a double-click: don't open the list
  listClickTimer = setTimeout(() => {
    closeListMenu();
    location.hash = "list-" + tile.dataset.id;
  }, 250);
});
$("todo-grid").addEventListener("dblclick", (e) => {
  const tile = e.target.closest(".tile:not(.add)");
  if (!tile) return;
  clearTimeout(listClickTimer);
  openListMenu(tile);
});
listMenu.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const id = listMenuId;
  closeListMenu();
  if (btn.dataset.act === "rename") openDialog("rename", id);
  else deleteList(id);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".list-menu") && !e.target.closest("#todo-grid .tile"))
    closeListMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeListMenu();
});
window.addEventListener("resize", closeListMenu);

/* ---------- List page: task tiles ---------- */
const addListTaskEl = (t) =>
  $("task-grid").appendChild(makeTile(t.title, t.color, t.id));

$("task-grid").addEventListener("click", (e) => {
  const tile = e.target.closest(".tile:not(.add)");
  if (tile) location.hash = "task-" + tile.dataset.id;
});

function showList(list) {
  currentListId = list.id;
  $("list-pill").textContent = list.name;
  $("task-grid")
    .querySelectorAll(".tile:not(.add)")
    .forEach((t) => t.remove());
  state.listTasks.filter((t) => t.listId === list.id).forEach(addListTaskEl);
}

/* ---------- Task page ---------- */
const itemsOf = () => state.items.filter((i) => i.taskId === currentTaskId);
const currentTask = () => state.listTasks.find((t) => t.id === currentTaskId);

function makeItemRow(item) {
  const li = makeRow({ id: item.id, text: item.title, done: item.done });
  const label = li.querySelector(".label");
  label.tabIndex = 0;
  label.setAttribute("role", "button");
  label.title = "Open details";
  if (item.priority) {
    const p = document.createElement("span");
    p.className = "prio " + item.priority;
    li.appendChild(p);
  }
  return li;
}

function renderItems() {
  $("ongoing-list").replaceChildren();
  $("completed-list").replaceChildren();
  itemsOf().forEach((item) =>
    $(item.done ? "completed-list" : "ongoing-list").appendChild(
      makeItemRow(item),
    ),
  );
}

function showDetail(task) {
  currentTaskId = task.id;
  const pill = $("detail-pill");
  pill.value = task.title;
  pill.dataset.color = task.color;
  // Tasks made before this option existed keep showing the criteria card
  $("criteria-card").hidden = task.assessment === false;
  renderItems();
  refreshDetail();
}

function refreshDetail() {
  const items = itemsOf();
  const open = items.filter((i) => !i.done);

  fillTimeline($("detail-timeline-list"), open, true);

  $("remaining").textContent = `${open.length}/${items.length}`;
  $("progress-fill").style.width = items.length
    ? (open.length / items.length) * 100 + "%"
    : "0%";

  const next = open
    .filter((i) => i.deadline)
    .sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
  if (next) {
    const n = daysUntil(next.deadline);
    $("next-date").textContent =
      n < 0
        ? "Overdue!"
        : n === 0
          ? "Due today!"
          : n === 1
            ? "1 more day!"
            : `${n} more days!`;
    $("next-title").textContent =
      fmtDate(next.deadline) + (next.time ? " · " + fmtTime(next.time) : "");
  } else {
    $("next-date").textContent = "/";
    $("next-title").textContent = "";
  }

  renderCriteria();
}

function renderCriteria() {
  const crit = state.criteria.filter((c) => c.taskId === currentTaskId);
  const donut = $("donut");
  const legend = $("legend");
  legend.replaceChildren();
  donut.querySelectorAll(".slice").forEach((n) => n.remove());
  donut.classList.toggle("has-criteria", crit.length > 0);

  let acc = 0;
  const stops = [];
  crit.forEach((c, i) => {
    const color = CHART[i % CHART.length];
    const from = Math.min(acc, 100);
    acc += c.weight;
    const to = Math.min(acc, 100);
    stops.push(`${color} ${from}% ${to}%`);

    if (to - from >= 3) {
      // % label inside the slice
      const mid = ((from + to) / 2 / 100) * 2 * Math.PI;
      const s = document.createElement("span");
      s.className = "slice";
      s.textContent = c.weight + "%";
      s.style.left = 50 + 35.045 * Math.sin(mid) + "%"; // percent, so it scales with the donut
      s.style.top = 50 - 35.045 * Math.cos(mid) + "%";
      donut.appendChild(s);
    }

    const li = document.createElement("li");
    const dot = document.createElement("i");
    dot.style.background = color;
    const name = document.createElement("span");
    name.textContent = c.name;
    li.append(dot, name);
    legend.appendChild(li);
  });
  if (acc < 100) stops.push(`#1a3a63 ${Math.min(acc, 100)}% 100%`); // unassigned part stays navy
  donut.style.background = stops.length
    ? `conic-gradient(${stops.join(", ")})`
    : "";
}

// Panel: circle completes / un-completes, anything else opens the details popup
$("view-detail").addEventListener("click", (e) => {
  const li = e.target.closest(".task");
  if (!li) return;
  const item = state.items.find((i) => i.id === li.dataset.id);
  if (!item) return;

  const dot = e.target.closest(".dot");
  if (!dot) {
    openItemDialog(item);
    return;
  }

  setDone(item, !item.done);
  save();
  li.classList.toggle("done", item.done);
  dot.setAttribute("aria-label", rowLabel(item.title, item.done));
  $(item.done ? "completed-list" : "ongoing-list").appendChild(li);
  refreshDetail();
});
$("view-detail").addEventListener("keydown", (e) => {
  if (
    (e.key === "Enter" || e.key === " ") &&
    e.target.matches(".task .label")
  ) {
    e.preventDefault();
    const item = state.items.find(
      (i) => i.id === e.target.closest(".task").dataset.id,
    );
    if (item) openItemDialog(item);
  }
});

// Click a date in the Deadline Timeline to open that task's details
function openFromChip(li) {
  const item = li && state.items.find((i) => i.id === li.dataset.id);
  if (item) openItemDialog(item);
}
$("detail-timeline-list").addEventListener("click", (e) =>
  openFromChip(e.target.closest("li[data-id]")),
);
$("detail-timeline-list").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openFromChip(e.target.closest("li[data-id]"));
  }
});

/* ---------- Task search: type in the pill to open the closest task ---------- */
const norm = (s) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

function lev(a, b) {
  // edit distance, so small typos still match
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let k = 1; k <= b.length; k++) {
      const tmp = row[k];
      row[k] = Math.min(
        row[k] + 1,
        row[k - 1] + 1,
        prev + (a[i - 1] === b[k - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return row[b.length];
}

function matchScore(query, title) {
  const q = norm(query);
  const t = norm(title);
  if (!q) return 0;
  if (t === q) return 100;
  const words = t.split(/[\s\-_.]+/).filter(Boolean);
  let best = 0;
  if (t.startsWith(q)) best = Math.max(best, 90 - (t.length - q.length) * 0.3);
  if (words.some((w) => w.startsWith(q))) best = Math.max(best, 80);
  if (t.includes(q)) best = Math.max(best, 70);
  if (q.length >= 2) {
    let i = 0; // letters appear in order, e.g. "tsk" -> "task 1"
    for (const ch of t) if (ch === q[i]) i++;
    if (i === q.length) best = Math.max(best, 45 + (20 * q.length) / t.length);
    for (const cand of [t, ...words, t.slice(0, q.length)]) {
      // typos, e.g. "sd1221" -> "sd1211"
      const sim = 1 - lev(q, cand) / Math.max(q.length, cand.length);
      if (sim >= 0.5) best = Math.max(best, 60 * sim);
    }
  }
  return best;
}

function searchPool() {
  const listName = Object.fromEntries(state.lists.map((l) => [l.id, l.name]));
  const tasks = state.listTasks.map((t) => ({
    kind: "task",
    id: t.id,
    taskId: t.id,
    title: t.title,
    ctx: "in " + (listName[t.listId] || "your lists"),
  }));
  const items = state.items.flatMap((i) => {
    const t = state.listTasks.find((x) => x.id === i.taskId);
    return t
      ? [
          {
            kind: "item",
            id: i.id,
            taskId: t.id,
            title: i.title,
            ctx: `in ${t.title} · ${listName[t.listId] || ""}`,
          },
        ]
      : [];
  });
  const lists = state.lists.map((l) => ({
    kind: "list",
    id: l.id,
    title: l.name,
    ctx: "List",
  }));
  return [...tasks, ...items, ...lists];
}

function findClosest(query, limit = 6) {
  const pool = searchPool();
  if (!norm(query))
    return pool.filter((p) => p.kind === "task").slice(0, limit);
  return pool
    .map((p) => ({ p, s: matchScore(query, p.title) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.title.localeCompare(b.p.title))
    .slice(0, limit)
    .map((x) => x.p);
}

const pill = $("detail-pill");
const suggest = $("task-suggest");
let results = [];
let active = -1;
let typed = false;
let pendingItem = null; // item to open after jumping to its task

function goTask(taskId, itemId) {
  pendingItem = itemId || null;
  const hash = "#task-" + taskId;
  if (location.hash === hash) route();
  else location.hash = hash;
}

function closeSuggest() {
  suggest.hidden = true;
  pill.setAttribute("aria-expanded", "false");
  pill.removeAttribute("aria-activedescendant");
  active = -1;
}

function renderSuggest() {
  results = findClosest(typed ? pill.value : "");
  suggest.replaceChildren();
  if (!results.length) {
    const li = document.createElement("li");
    li.className = "none";
    li.textContent = "No task found – try another name";
    suggest.appendChild(li);
  }
  results.forEach((r, i) => {
    const li = document.createElement("li");
    li.id = "sug-" + i;
    li.setAttribute("role", "option");
    li.dataset.index = i;
    const name = document.createElement("strong");
    name.textContent = r.title;
    const ctx = document.createElement("small");
    ctx.textContent = r.ctx;
    li.append(name, ctx);
    suggest.appendChild(li);
  });
  active = results.length && typed ? 0 : -1; // best match is pre-selected once you type
  markActive();
  suggest.hidden = false;
  pill.setAttribute("aria-expanded", "true");
}

function markActive() {
  suggest.querySelectorAll("li[role=option]").forEach((li, i) => {
    li.classList.toggle("active", i === active);
    li.setAttribute("aria-selected", String(i === active));
  });
  if (active >= 0) pill.setAttribute("aria-activedescendant", "sug-" + active);
  else pill.removeAttribute("aria-activedescendant");
}

function chooseResult(i) {
  const r = results[i];
  if (!r) return;
  closeSuggest();
  pill.blur();
  if (r.kind === "list") location.hash = "list-" + r.id;
  else goTask(r.taskId, r.kind === "item" ? r.id : null);
}

pill.addEventListener("focus", () => {
  typed = false;
  pill.select();
  renderSuggest();
});
pill.addEventListener("input", () => {
  typed = true;
  renderSuggest();
});
pill.addEventListener("blur", () => {
  closeSuggest();
  const task = currentTask();
  if (task) pill.value = task.title; // go back to showing the open task's name
});
pill.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (suggest.hidden) renderSuggest();
    if (!results.length) return;
    active =
      (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) %
      results.length;
    markActive();
  } else if (e.key === "Enter") {
    e.preventDefault();
    chooseResult(active >= 0 ? active : 0);
  } else if (e.key === "Escape") {
    pill.blur();
  }
});
// mousedown (not click) so the pill doesn't lose focus before the choice registers
suggest.addEventListener("mousedown", (e) => {
  e.preventDefault();
  const li = e.target.closest("li[role=option]");
  if (li) chooseResult(Number(li.dataset.index));
});

/* ---------- Task details popup (title, priority, deadline, description, files) ---------- */
const idlg = $("item-dialog");

function openItemDialog(item) {
  draft = item
    ? { ...item, files: [...(item.files || [])] }
    : {
        id: null,
        title: "",
        deadline: "",
        time: "",
        desc: "",
        priority: "",
        done: false,
        files: [],
      };
  $("item-title").value = draft.title;
  $("item-deadline").value = draft.deadline || "";
  $("item-time").value = draft.time || "";
  $("item-desc").value = draft.desc || "";
  $("item-name").value = draft.title;
  // New task = the "Name" form; tapping an existing task = the details view with the big title
  const isNew = !draft.id;
  idlg.dataset.mode = isNew ? "new" : "edit";
  $("item-name").required = isNew;
  $("item-title").required = !isNew;
  showDateText();
  showTimeText();
  closeTimePop();
  $("file-msg").textContent = "";
  draftSaved = false;
  newFileIds = new Set();
  origFileIds = draft.files.map((f) => f.id).filter(Boolean);
  syncDraft();
  idlg.showModal();
  autosize($("item-desc"));
  if (isNew) $("item-name").focus();
}

const fmtLong = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
};
function showDateText() {
  // "22 November 2026" instead of the browser's dd/mm/yyyy
  const v = $("item-deadline").value;
  const t = $("date-text");
  t.textContent = v ? fmtLong(v) : "Choose the date";
  t.classList.toggle("placeholder", !v);
}
function showTimeText() {
  // "2:30 PM", or a placeholder when no time is set
  const v = $("item-time").value;
  const t = $("time-text");
  t.textContent = v ? fmtTime(v) : "Time";
  t.classList.toggle("placeholder", !v);
}
/* Time popup: type hh : mm, pick AM / PM from a dropdown. "item-time" stores 24h "HH:MM". */
const timePop = $("time-pop");
const tpHour = $("tp-hour");
const tpMin = $("tp-min");
const tpAmpm = $("tp-ampm");
const tpMenu = $("tp-menu");
let tpPM = false;

function closeAmpmMenu() {
  tpMenu.hidden = true;
  tpAmpm.setAttribute("aria-expanded", "false");
}
function closeTimePop() {
  timePop.hidden = true;
  closeAmpmMenu();
  $("time-btn").setAttribute("aria-expanded", "false");
}
function setAmpm(pm) {
  tpPM = pm;
  tpAmpm.textContent = pm ? "PM" : "AM";
}
function markAmpm(hoverLi) {
  tpMenu.querySelectorAll("li").forEach((li) => {
    const on = hoverLi ? li === hoverLi : (li.dataset.v === "PM") === tpPM;
    li.classList.toggle("active", on);
    li.setAttribute("aria-selected", String(on));
  });
}
function openTimePop() {
  const v = $("item-time").value;
  if (v) {
    const [h, m] = v.split(":").map(Number);
    tpHour.value = String(h % 12 || 12);
    tpMin.value = String(m).padStart(2, "0");
    setAmpm(h >= 12);
  } else {
    tpHour.value = "12";
    tpMin.value = "00";
    setAmpm(false);
  }
  timePop.hidden = false;
  $("time-btn").setAttribute("aria-expanded", "true");
  tpHour.focus();
  tpHour.select();
}
function commitTime() {
  const h = Math.min(12, Math.max(1, parseInt(tpHour.value, 10) || 12));
  const m = Math.min(59, Math.max(0, parseInt(tpMin.value, 10) || 0));
  const h24 = (h % 12) + (tpPM ? 12 : 0);
  $("item-time").value =
    String(h24).padStart(2, "0") + ":" + String(m).padStart(2, "0");
  showTimeText();
}
function stepTime(input, delta) {
  const isMin = input === tpMin;
  const [lo, hi] = isMin ? [0, 59] : [1, 12];
  let n = parseInt(input.value, 10);
  n = isNaN(n) ? lo : n + delta;
  if (n > hi) n = lo;
  if (n < lo) n = hi;
  input.value = isMin ? String(n).padStart(2, "0") : String(n);
  commitTime();
}

$("time-btn").addEventListener("click", () =>
  timePop.hidden ? openTimePop() : closeTimePop(),
);
$("tp-clear").addEventListener("click", () => {
  $("item-time").value = "";
  showTimeText();
  closeTimePop();
  $("time-btn").focus();
});

tpHour.addEventListener("input", () => {
  tpHour.value = tpHour.value.replace(/\D/g, "").slice(0, 2);
  if (Number(tpHour.value) > 12) tpHour.value = "12";
  if (!tpHour.value) return;
  commitTime();
  // jump to the minutes once the hour can't get any longer
  if (tpHour.value.length === 2 || Number(tpHour.value) > 1) {
    tpMin.focus();
    tpMin.select();
  }
});
tpMin.addEventListener("input", () => {
  tpMin.value = tpMin.value.replace(/\D/g, "").slice(0, 2);
  if (Number(tpMin.value) > 59) tpMin.value = "59";
  commitTime();
  if (tpMin.value.length === 2) tpAmpm.focus();
});
[tpHour, tpMin].forEach((inp) => {
  inp.addEventListener("focus", () => inp.select());
  inp.addEventListener("blur", () => {
    // tidy the display: "5" -> "05" minutes, empty -> 12 / 00
    if (inp === tpHour) inp.value = String(parseInt(inp.value, 10) || 12);
    else inp.value = String(parseInt(inp.value, 10) || 0).padStart(2, "0");
  });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      stepTime(inp, e.key === "ArrowUp" ? 1 : -1);
    } else if (/^[ap]$/i.test(e.key)) {
      e.preventDefault(); // type "a" or "p" to switch AM / PM
      setAmpm(e.key.toLowerCase() === "p");
      commitTime();
    }
  });
});

tpAmpm.addEventListener("click", () => {
  if (tpMenu.hidden) {
    tpMenu.hidden = false;
    tpAmpm.setAttribute("aria-expanded", "true");
    markAmpm();
  } else closeAmpmMenu();
});
tpMenu.addEventListener("mouseover", (e) => {
  const li = e.target.closest("li");
  if (li) markAmpm(li);
});
tpMenu.addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  setAmpm(li.dataset.v === "PM");
  closeAmpmMenu();
  commitTime();
  tpAmpm.focus();
});
timePop.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault(); // close just the time popup, not the whole task popup
    e.stopPropagation();
    if (!tpMenu.hidden) closeAmpmMenu();
    else {
      closeTimePop();
      $("time-btn").focus();
    }
  } else if (e.key === "Enter" && e.target.matches(".tp-input")) {
    e.preventDefault(); // don't submit the task form
    closeTimePop();
    $("time-btn").focus();
  }
});
document.addEventListener("click", (e) => {
  if (
    !timePop.hidden &&
    !e.target.closest("#time-pop") &&
    !e.target.closest("#time-btn")
  )
    closeTimePop();
});
function autosize(ta) {
  // description grows with its text
  ta.style.height = "auto";
  if (ta.scrollHeight) ta.style.height = ta.scrollHeight + 4 + "px";
}
$("date-btn").addEventListener("click", () => {
  const input = $("item-deadline");
  try {
    input.showPicker();
  } catch (err) {
    input.focus();
    input.click();
  }
});
$("item-deadline").addEventListener("change", showDateText);
$("item-desc").addEventListener("input", (e) => autosize(e.target));

function syncDraft() {
  const done = $("item-done");
  done.classList.toggle("on", draft.done);
  done.setAttribute("aria-pressed", String(draft.done));
  const prio = $("item-prio");
  prio.dataset.prio = draft.priority;
  prio.setAttribute(
    "aria-label",
    `Priority colour: ${draft.priority || "none"}. Click to change`,
  );

  const ul = $("item-files");
  ul.replaceChildren();
  draft.files.forEach((f, i) => {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.className = "file-link";
    link.textContent = f.name;
    link.target = "_blank";
    link.rel = "noopener";
    if (!/^(application\/pdf|image\/|text\/)/.test(f.type || ""))
      link.download = f.name; // keep the real name for downloads
    resolveFileUrl(f).then((url) => {
      if (url) link.href = url;
    });
    const size = document.createElement("small");
    size.className = "file-size";
    size.textContent = f.size ? fmtSize(f.size) : "";
    const x = document.createElement("button");
    x.type = "button";
    x.className = "file-x";
    x.textContent = "×";
    x.setAttribute("aria-label", `Remove ${f.name}`);
    x.addEventListener("click", () => {
      draft.files.splice(i, 1);
      syncDraft();
    });
    li.append(link, size, x);
    ul.appendChild(li);
  });
}

const urlCache = new Map(); // file id -> blob URL
async function resolveFileUrl(f) {
  if (f.id) {
    if (urlCache.has(f.id)) return urlCache.get(f.id);
    try {
      const blob = await getFile(f.id);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      urlCache.set(f.id, url);
      return url;
    } catch (err) {
      return null;
    }
  }
  if (f.data) {
    // not migrated yet
    try {
      const bytes = Uint8Array.from(atob(f.data.split(",")[1]), (ch) =>
        ch.charCodeAt(0),
      );
      return URL.createObjectURL(
        new Blob([bytes], { type: f.type || "application/octet-stream" }),
      );
    } catch (err) {
      return f.data;
    }
  }
  return null;
}

$("add-item").addEventListener("click", () => openItemDialog(null));
$("item-done").addEventListener("click", () => {
  draft.done = !draft.done;
  syncDraft();
});
$("item-prio").addEventListener("click", () => {
  draft.priority = PRIOS[(PRIOS.indexOf(draft.priority) + 1) % PRIOS.length];
  syncDraft();
});

$("add-file").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !draft) return;
  const msg = $("file-msg");
  if (file.size > MAX_FILE) {
    msg.textContent = `${file.name} is too big – files must be under 30 MB.`;
    return;
  }

  const btn = $("add-file");
  btn.disabled = true;
  btn.textContent = "Attaching…";
  const entry = {
    id: uid(),
    name: file.name,
    type: file.type,
    size: file.size,
  };
  try {
    await putFile(entry.id, file);
  } catch (err) {
    msg.textContent =
      "Couldn't store this file – your browser's storage may be full or blocked.";
    btn.disabled = false;
    btn.textContent = "+ Add file";
    return;
  }
  btn.disabled = false;
  btn.textContent = "+ Add file";
  if (!draft) {
    deleteFile(entry.id);
    return;
  } // popup was closed while attaching
  msg.textContent = "";
  newFileIds.add(entry.id);
  draft.files.push(entry);
  syncDraft();
});

$("item-form").addEventListener("submit", () => {
  const title = (draft.id ? $("item-title") : $("item-name")).value.trim();
  const taskId = draft.id ? draft.taskId : currentTaskId; // popup can also open from the home page
  if (!title || !taskId) return;
  draftSaved = true;
  Object.assign(draft, {
    title,
    deadline: $("item-deadline").value,
    time: $("item-deadline").value ? $("item-time").value : "", // a time needs a date
    desc: $("item-desc").value.trim(),
  });

  if (draft.id) {
    const i = state.items.findIndex((x) => x.id === draft.id);
    if (i >= 0) {
      const wasDone = state.items[i].done;
      const prevAt = state.items[i].doneAt;
      state.items[i] = { ...state.items[i], ...draft };
      if (!draft.done) delete state.items[i].doneAt;
      else state.items[i].doneAt = wasDone && prevAt ? prevAt : Date.now();
    }
  } else {
    const rec = { ...draft, id: uid(), taskId };
    if (rec.done) rec.doneAt = Date.now();
    state.items.push(rec);
  }
  save();
  if (currentTaskId) {
    renderItems();
    refreshDetail();
  } else {
    renderHomeTimeline(); // opened from the home timeline: refresh its dates
  }
  renderSidebar();
});
idlg.addEventListener("close", () => {
  closeTimePop();
  if (draft) {
    const keep = new Set(draft.files.map((f) => f.id));
    // saved: drop files you removed; cancelled: drop files you just attached
    const drop = draftSaved
      ? [...origFileIds, ...newFileIds].filter((id) => !keep.has(id))
      : [...newFileIds];
    drop.forEach(deleteFile);
  }
  draft = null;
  draftSaved = false;
  newFileIds = new Set();
  origFileIds = [];
});

/* ---------- Routing ---------- */
function route() {
  const m = location.hash.match(/^#(list|task)-(.+)$/);
  let view = "home";

  if (m && m[1] === "list") {
    const list = state.lists.find((l) => l.id === m[2]);
    if (list) {
      showList(list);
      view = "list";
    }
  } else if (m && m[1] === "task") {
    const task = state.listTasks.find((t) => t.id === m[2]);
    if (task) {
      currentListId = task.listId;
      showDetail(task);
      view = "detail";
    }
  }

  if (view !== "list" && view !== "detail") currentListId = null;
  if (view !== "detail") currentTaskId = null;

  if (view === "home") renderHomeTimeline(); // picks up any deadline changes made on task pages
  if (view !== "detail") renderSidebar(); // keeps "This Week's Tasks" up to date
  $("view-home").hidden = view !== "home";
  $("view-list").hidden = view !== "list";
  $("view-detail").hidden = view !== "detail";
  $("sidebar-tasks").hidden = view === "detail";
  $("sidebar-summary").hidden = view !== "detail";

  if (view === "detail" && pendingItem) {
    const item = state.items.find((i) => i.id === pendingItem);
    pendingItem = null;
    if (item) openItemDialog(item);
  }
}
window.addEventListener("hashchange", route);

/* ---------- Simple popup (new list / new task / new criterion) ---------- */
const MODES = {
  list: {
    title: "To - do List Title",
    placeholder: "Add the title of the To - do list",
  },
  task: {
    title: "Task Name",
    placeholder: "Add the name of the grouping",
    assessment: true,
  },
  rename: {
    title: "Rename List",
    placeholder: "Add the new title of the To - do list",
  },
  criterion: {
    title: "Assessment Criterion",
    placeholder: "Add the name of the criterion",
    extra: { text: "Weight (%)", placeholder: "e.g. 30" },
  },
};
const dialog = $("list-dialog");

function openDialog(mode, targetId = null) {
  dialogMode = mode;
  renameId = targetId;
  const cfg = MODES[mode];
  $("dialog-title").textContent = cfg.title;
  const nameInput = dialog.querySelector("input[name=name]");
  nameInput.placeholder = cfg.placeholder;
  if (mode === "rename") {
    const l = state.lists.find((x) => x.id === targetId);
    nameInput.value = l ? l.name : "";
  }
  $("assess-row").hidden = !cfg.assessment; // "Assessment" option only when adding a task
  $("assess-input").checked = false;

  const extra = $("extra-input");
  $("extra-wrap").hidden = !cfg.extra;
  extra.required = !!cfg.extra;
  if (cfg.extra) {
    extra.type = "number";
    extra.min = 1;
    extra.max = 100;
    extra.placeholder = cfg.extra.placeholder;
    $("extra-text").textContent = cfg.extra.text;
  }
  dialog.showModal();
}

$("add-list").addEventListener("click", () => openDialog("list"));
$("add-task").addEventListener("click", () => openDialog("task"));
$("add-criterion").addEventListener("click", () => openDialog("criterion"));

$("list-form").addEventListener("submit", (e) => {
  if (e.submitter && e.submitter.value === "cancel") return;
  const data = new FormData(e.target);
  const name = String(data.get("name")).trim();
  const extra = String(data.get("extra") || "");
  if (!name) return;

  if (dialogMode === "list") {
    const list = {
      id: uid(),
      name,
      deadline: "",
      color: COLORS[state.lists.length % COLORS.length],
    };
    state.lists.push(list);
    addListEl(list);
    renderHomeTimeline();
  } else if (dialogMode === "rename" && renameId) {
    const l = state.lists.find((x) => x.id === renameId);
    if (l) {
      l.name = name;
      const t = $("todo-grid").querySelector(`.tile[data-id="${renameId}"]`);
      if (t) {
        t.title = name;
        t.querySelector("span").textContent = name;
      }
      renderHomeTimeline();
    }
  } else if (dialogMode === "task" && currentListId) {
    const n = state.listTasks.filter((t) => t.listId === currentListId).length;
    const t = {
      id: uid(),
      listId: currentListId,
      title: name,
      color: COLORS[n % COLORS.length],
      assessment: data.get("assessment") === "on", // ticked = the task has Assessment Criteria
    };
    state.listTasks.push(t);
    addListTaskEl(t);
  } else if (dialogMode === "criterion" && currentTaskId) {
    const weight = Math.min(100, Math.max(1, Math.round(Number(extra)) || 0));
    state.criteria.push({ id: uid(), taskId: currentTaskId, name, weight });
    refreshDetail();
  }
  save();
});
dialog.addEventListener("close", () => $("list-form").reset());

// Click outside a popup card (on the backdrop) to cancel
document.querySelectorAll("dialog").forEach((d) =>
  d.addEventListener("click", (e) => {
    if (e.target !== d) return; // clicks on anything inside the card never close it
    const r = d.getBoundingClientRect();
    const inside =
      e.clientX >= r.left &&
      e.clientX <= r.right &&
      e.clientY >= r.top &&
      e.clientY <= r.bottom;
    if (!inside) d.close();
  }),
);

/* ---------- Initial render ---------- */
stampLegacyDone();
renderSidebar();
state.lists.forEach(addListEl);
renderHomeTimeline();
route();
migrateLegacyFiles();

/* ---------- Top bar: back, home and Canvas buttons ---------- */
document.querySelectorAll(".canvas-link").forEach((a) => {
  if (!CANVAS_URL) return; // no link yet: the logo is just a picture
  a.href = CANVAS_URL;
  a.target = "_blank";
  a.rel = "noopener";
});

// Back = the page you were just on. If you opened this page directly (no history yet),
// go up one level instead: task -> its list -> home.
let appNav = false; // true once you've moved between pages inside the app
let skipNav = false; // our own "go up one level" shouldn't count as that
window.addEventListener("hashchange", () => {
  if (skipNav) skipNav = false;
  else appNav = true;
});
document.querySelectorAll(".back-btn").forEach((btn) =>
  btn.addEventListener("click", () => {
    if (appNav) {
      history.back();
      return;
    }
    const target = currentTaskId ? "#list-" + currentListId : "#";
    skipNav = true; // replace (not push) so Back never ping-pongs between two pages
    location.replace(location.pathname + location.search + target);
  }),
);
