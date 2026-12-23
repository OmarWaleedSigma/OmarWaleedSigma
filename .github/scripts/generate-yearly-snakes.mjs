import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const USERNAME = process.env.GITHUB_USER || "OmarWaleedSigma";
const TOKEN = process.env.GITHUB_TOKEN;
const OUTPUT_DIR = resolve(process.cwd(), "dist");
const README_PATH = resolve(process.cwd(), "README.md");

if (!TOKEN) {
  console.error("Missing GITHUB_TOKEN environment variable.");
  process.exit(1);
}

const LEVEL_MAP = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4,
};

const PALETTES = {
  dark: {
    bg: "#070B14",
    border: "#1E313D",
    title: "#00F5A0",
    subtitle: "#8B9FB3",
    dots: ["#161B22", "#0E4429", "#006D32", "#26A641", "#39D353"],
    snakeHead: "#00D9FF",
    snakeBody: ["#00F5A0", "#00D9FF", "#7B61FF", "#FF0080"],
  },
  light: {
    bg: "#FFFFFF",
    border: "#D0D7DE",
    title: "#007A55",
    subtitle: "#57606A",
    dots: ["#EBEDF0", "#9BE9A8", "#40C463", "#30A14E", "#216E39"],
    snakeHead: "#7B61FF",
    snakeBody: ["#7B61FF", "#00B4D8", "#00C896", "#216E39"],
  },
};

async function graphql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "yearly-snake-generator",
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

async function getCreatedYear(login) {
  const data = await graphql(
    `
      query ($login: String!) {
        user(login: $login) {
          createdAt
        }
      }
    `,
    { login }
  );
  if (!data?.user?.createdAt) {
    throw new Error(`Could not resolve createdAt for ${login}`);
  }
  return new Date(data.user.createdAt).getUTCFullYear();
}

async function getYearCalendar(login, year) {
  const from = `${year}-01-01T00:00:00Z`;
  const to = `${year}-12-31T23:59:59Z`;
  const data = await graphql(
    `
      query ($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          contributionsCollection(from: $from, to: $to) {
            contributionCalendar {
              totalContributions
              weeks {
                contributionDays {
                  date
                  contributionCount
                  contributionLevel
                }
              }
            }
          }
        }
      }
    `,
    { login, from, to }
  );
  return data.user.contributionsCollection.contributionCalendar;
}

function buildSnakeSvg(year, calendar, mode) {
  const pal = PALETTES[mode];
  const cell = 12;
  const gap = 3;
  const step = cell + gap;
  const weeks = calendar.weeks || [];
  const cols = Math.max(weeks.length, 53);
  const rows = 7;
  const padX = 20;
  const topY = 42;
  const width = padX * 2 + cols * step - gap;
  const height = topY + rows * step - gap + 24;

  // Build ordered serpentine path of active grid coordinates
  const cells = [];
  const path = [];
  for (let c = 0; c < weeks.length; c++) {
    const days = weeks[c].contributionDays || [];
    for (let r = 0; r < days.length; r++) {
      const level = LEVEL_MAP[days[r].contributionLevel] ?? 0;
      const x = padX + c * step;
      const y = topY + r * step;
      cells.push({ x, y, level, count: days[r].contributionCount, date: days[r].date });
    }
    if (c % 2 === 0) {
      for (let r = 0; r < days.length; r++) {
        path.push({ c, r });
      }
    } else {
      for (let r = days.length - 1; r >= 0; r--) {
        path.push({ c, r });
      }
    }
  }

  const totalSteps = Math.max(path.length, 1);
  const durationSec = Math.max(18, Math.round(totalSteps * 0.065));
  const snakeLen = 5;

  // Build SVG keyTimes/values for snake segments
  const keyCoords = (offset) => {
    const xs = [];
    const ys = [];
    const samples = Math.min(totalSteps, 90);
    for (let i = 0; i <= samples; i++) {
      const rawIdx = Math.floor((i / samples) * (totalSteps - 1)) - offset;
      const idx = ((rawIdx % totalSteps) + totalSteps) % totalSteps;
      const p = path[idx] || { c: 0, r: 0 };
      xs.push(padX + p.c * step);
      ys.push(topY + p.r * step);
    }
    return { xValues: xs.join(";"), yValues: ys.join(";") };
  };

  // Cells markup (subtle eaten flash when snake passes nearby)
  const cellMap = new Map();
  path.forEach((p, idx) => cellMap.set(`${p.c},${p.r}`, idx));

  const rects = cells
    .map((dot) => {
      const baseColor = pal.dots[dot.level] || pal.dots[0];
      if (dot.level === 0) {
        return `<rect x="${dot.x}" y="${dot.y}" width="${cell}" height="${cell}" rx="2.5" fill="${baseColor}"/>`;
      }
      const c = Math.round((dot.x - padX) / step);
      const r = Math.round((dot.y - topY) / step);
      const pIdx = cellMap.get(`${c},${r}`) ?? 0;
      const tHit = (pIdx / totalSteps).toFixed(4);
      const tAfter = Math.min(0.9999, pIdx / totalSteps + 0.008).toFixed(4);
      return `<rect x="${dot.x}" y="${dot.y}" width="${cell}" height="${cell}" rx="2.5" fill="${baseColor}">
        <title>${dot.date}: ${dot.count} contributions</title>
        <animate attributeName="fill" values="${baseColor};${baseColor};${pal.dots[0]};${pal.dots[0]};${baseColor}" keyTimes="0;${tHit};${tAfter};0.96;1" dur="${durationSec}s" repeatCount="indefinite"/>
      </rect>`;
    })
    .join("\n  ");

  // Snake segments markup (tail to head so head draws on top)
  const snakeParts = [];
  for (let s = snakeLen - 1; s >= 0; s--) {
    const { xValues, yValues } = keyCoords(s * 2);
    const fill = s === 0 ? pal.snakeHead : pal.snakeBody[s - 1] || pal.snakeHead;
    const size = s === 0 ? cell : Math.max(8, cell - s);
    const pad = (cell - size) / 2;
    const opacity = s === 0 ? "1" : (0.92 - s * 0.14).toFixed(2);
    snakeParts.push(`<rect x="0" y="0" width="${size}" height="${size}" rx="3" fill="${fill}" opacity="${opacity}" transform="translate(${pad},${pad})">
    <animate attributeName="x" values="${xValues}" dur="${durationSec}s" repeatCount="indefinite"/>
    <animate attributeName="y" values="${yValues}" dur="${durationSec}s" repeatCount="indefinite"/>
  </rect>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${USERNAME} ${year} contribution snake">
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="12" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1.5"/>
  <text x="${padX}" y="26" font-family="'JetBrains Mono','Segoe UI',monospace" font-size="13" font-weight="700" fill="${pal.title}">🐍 ${year} CONTRIBUTION SNAKE</text>
  <text x="${width - padX}" y="26" text-anchor="end" font-family="'JetBrains Mono','Segoe UI',monospace" font-size="12" fill="${pal.subtitle}">${calendar.totalContributions} contributions in ${year}</text>
  ${rects}
  ${snakeParts.join("\n  ")}
</svg>\n`;
}

function updateReadme(years) {
  const startMarker = "<!-- YEARLY-SNAKES:START -->";
  const endMarker = "<!-- YEARLY-SNAKES:END -->";
  let readme = readFileSync(README_PATH, "utf8");
  const startIdx = readme.indexOf(startMarker);
  const endIdx = readme.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    console.warn("YEARLY-SNAKES markers not found in README.md; skipping README update.");
    return;
  }

  const blocks = years.map((entry, idx) => {
    const openAttr = idx === 0 ? " open" : "";
    return `<details${openAttr}>
  <summary><b>📅 ${entry.year}</b> — ${entry.total} contributions</summary>

  <br/>

  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://raw.githubusercontent.com/${USERNAME}/${USERNAME}/output/snake-${entry.year}-dark.svg"
    />
    <img
      src="https://raw.githubusercontent.com/${USERNAME}/${USERNAME}/output/snake-${entry.year}.svg"
      alt="${USERNAME} ${entry.year} contribution snake animation"
      width="100%"
    />
  </picture>
</details>`;
  });

  const replacement = `${startMarker}\n${blocks.join("\n\n")}\n${endMarker}`;
  readme = readme.slice(0, startIdx) + replacement + readme.slice(endIdx + endMarker.length);
  writeFileSync(README_PATH, readme, "utf8");
}

async function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const startYear = await getCreatedYear(USERNAME);
  const currentYear = new Date().getUTCFullYear();
  console.log(`Generating yearly snakes for ${USERNAME}: ${startYear}..${currentYear}`);

  const generated = [];
  for (let year = currentYear; year >= startYear; year--) {
    const calendar = await getYearCalendar(USERNAME, year);
    writeFileSync(resolve(OUTPUT_DIR, `snake-${year}.svg`), buildSnakeSvg(year, calendar, "light"), "utf8");
    writeFileSync(resolve(OUTPUT_DIR, `snake-${year}-dark.svg`), buildSnakeSvg(year, calendar, "dark"), "utf8");
    generated.push({ year, total: calendar.totalContributions });
    console.log(`  ✔ ${year}: ${calendar.totalContributions} contributions`);
  }

  updateReadme(generated);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
