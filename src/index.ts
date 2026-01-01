import Anthropic from '@anthropic-ai/sdk';
import { chromium, Browser, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { parseGpxContent } from './gpx-parser.js';
import type { ScrapedCourse, ScrapeResult, AidStation, Screenshot } from './types.js';

const targetUrl = process.argv[2];
if (!targetUrl) {
  console.error('Usage: bun run start <url>');
  console.error('Example: bun run start https://montblanc.utmb.world/races/ccc');
  process.exit(1);
}

const outputDir = path.join(process.cwd(), 'output', new Date().toISOString().split('T')[0]);
fs.mkdirSync(outputDir, { recursive: true });

const client = new Anthropic();
let browser: Browser | null = null;
let page: Page | null = null;

const state = {
  course: {
    sourceUrl: targetUrl,
    scrapedAt: new Date().toISOString(),
    source: 'official' as const,
    hasGpx: false,
    segments: [],
    aidStations: [],
    screenshots: [],
    tags: [],
  } as Partial<ScrapedCourse>,
  screenshots: [] as Screenshot[],
  errors: [] as string[],
  warnings: [] as string[],
};

const BLOCKED_PATTERNS = [
  '**/*hs-scripts*', '**/*hubspot*', '**/*hs-analytics*', '**/*hs-banner*',
  '**/*hs-sites*', '**/*hs-web-interactive*', '**/hs-sites-eu1.com/**',
  '**/*onetrust*', '**/*cookielaw*', '**/*cookie-consent*',
  '**/*cdn.cookielaw.org*', '**/*optanon*',
];

const tools: Anthropic.Tool[] = [
  {
    name: 'navigate',
    description: 'Navigate to a URL',
    input_schema: {
      type: 'object' as const,
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },
  {
    name: 'screenshot',
    description: 'Take a screenshot',
    input_schema: {
      type: 'object' as const,
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        selector: { type: 'string' },
        fullPage: { type: 'boolean' },
      },
      required: ['name', 'description'],
    },
  },
  {
    name: 'get_page_content',
    description: 'Get page text content',
    input_schema: {
      type: 'object' as const,
      properties: { selector: { type: 'string' } },
      required: [],
    },
  },
  {
    name: 'find_elements',
    description: 'Find elements by selector',
    input_schema: {
      type: 'object' as const,
      properties: {
        selector: { type: 'string' },
        attributes: { type: 'array', items: { type: 'string' } },
      },
      required: ['selector'],
    },
  },
  {
    name: 'click',
    description: 'Click an element',
    input_schema: {
      type: 'object' as const,
      properties: { selector: { type: 'string' } },
      required: ['selector'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the page',
    input_schema: {
      type: 'object' as const,
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
        amount: { type: 'number' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'download_gpx',
    description: 'Download and parse a GPX file',
    input_schema: {
      type: 'object' as const,
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },
  {
    name: 'download_file',
    description: 'Download any file',
    input_schema: {
      type: 'object' as const,
      properties: {
        url: { type: 'string' },
        filename: { type: 'string' },
      },
      required: ['url', 'filename'],
    },
  },
  {
    name: 'click_download',
    description: 'Click download button and save file',
    input_schema: {
      type: 'object' as const,
      properties: {
        selector: { type: 'string' },
        expectedFilename: { type: 'string' },
      },
      required: ['selector'],
    },
  },
  {
    name: 'extract_race_info',
    description: 'Save race information',
    input_schema: {
      type: 'object' as const,
      properties: {
        name: { type: 'string' },
        distanceKm: { type: 'number' },
        elevationGainM: { type: 'number' },
        elevationLossM: { type: 'number' },
        location: { type: 'string' },
        country: { type: 'string' },
        year: { type: 'number' },
        raceStartTime: { type: 'string' },
        cutoffTime: { type: 'string' },
        description: { type: 'string' },
        difficulty: { type: 'string' },
        itraPoints: { type: 'number' },
        itraMountainLevel: { type: 'number' },
      },
      required: ['name', 'distanceKm', 'elevationGainM'],
    },
  },
  {
    name: 'add_aid_station',
    description: 'Add an aid station',
    input_schema: {
      type: 'object' as const,
      properties: {
        km: { type: 'number' },
        name: { type: 'string' },
        elevation: { type: 'number' },
        type: { type: 'string', enum: ['water-only', 'full-aid'] },
        cutoffTime: { type: 'string' },
        services: { type: 'array', items: { type: 'string' } },
        dropBag: { type: 'boolean' },
      },
      required: ['km', 'name', 'elevation', 'type'],
    },
  },
  {
    name: 'add_tag',
    description: 'Add a tag',
    input_schema: {
      type: 'object' as const,
      properties: { tag: { type: 'string' } },
      required: ['tag'],
    },
  },
  {
    name: 'finish',
    description: 'Complete scraping and save result',
    input_schema: {
      type: 'object' as const,
      properties: {
        slug: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['slug'],
    },
  },
  {
    name: 'wait',
    description: 'Wait for duration or element',
    input_schema: {
      type: 'object' as const,
      properties: {
        ms: { type: 'number' },
        selector: { type: 'string' },
      },
      required: [],
    },
  },
  {
    name: 'dismiss_overlays',
    description: 'Remove popups and overlays blocking clicks',
    input_schema: {
      type: 'object' as const,
      properties: {},
      required: [],
    },
  },
];

async function executeTool(name: string, input: Record<string, unknown>): Promise<string> {
  if (!page) return JSON.stringify({ error: 'Browser not initialized' });

  try {
    switch (name) {
      case 'navigate':
        await page.goto(input.url as string, { waitUntil: 'networkidle', timeout: 30000 });
        return JSON.stringify({ success: true, title: await page.title(), url: page.url() });

      case 'screenshot': {
        const filename = `${input.name}.png`;
        const filepath = path.join(outputDir, filename);
        if (input.selector) {
          const el = await page.$(input.selector as string);
          if (!el) return JSON.stringify({ error: `Element not found: ${input.selector}` });
          await el.screenshot({ path: filepath });
        } else {
          await page.screenshot({ path: filepath, fullPage: !!input.fullPage });
        }
        state.screenshots.push({ name: filename, path: filepath, description: input.description as string });
        return JSON.stringify({ success: true, path: filepath });
      }

      case 'get_page_content': {
        let content = input.selector
          ? (await page.$(input.selector as string))?.innerText() ?? ''
          : await page.evaluate(() => document.body.innerText);
        content = await content;
        if (content.length > 8000) content = content.substring(0, 8000) + '\n... [truncated]';
        return content;
      }

      case 'find_elements': {
        const elements = await page.$$(input.selector as string);
        const results = await Promise.all(
          elements.slice(0, 50).map(async (el) => {
            const text = await el.innerText().catch(() => '');
            const attrs: Record<string, string | null> = {};
            if (input.attributes) {
              for (const attr of input.attributes as string[]) {
                attrs[attr] = await el.getAttribute(attr);
              }
            }
            return { text: text.substring(0, 500), attrs };
          })
        );
        return JSON.stringify(results);
      }

      case 'click':
        await page.click(input.selector as string, { timeout: 5000 });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        return JSON.stringify({ success: true });

      case 'scroll':
        if (input.direction === 'top') await page.evaluate(() => window.scrollTo(0, 0));
        else if (input.direction === 'bottom') await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        else if (input.direction === 'down') await page.evaluate((a) => window.scrollBy(0, a), (input.amount as number) || 500);
        else if (input.direction === 'up') await page.evaluate((a) => window.scrollBy(0, -a), (input.amount as number) || 500);
        return JSON.stringify({ success: true });

      case 'download_gpx': {
        const res = await fetch(input.url as string);
        if (!res.ok) return JSON.stringify({ error: `Failed: ${res.status}` });
        const gpxContent = await res.text();
        const gpxPath = path.join(outputDir, 'course.gpx');
        fs.writeFileSync(gpxPath, gpxContent);
        try {
          const parsed = parseGpxContent(gpxContent);
          Object.assign(state.course, {
            gpxUrl: input.url,
            gpxFilename: 'course.gpx',
            hasGpx: true,
            segments: parsed.segments,
            elevationSparkline: parsed.elevationSparkline,
            distanceKm: state.course.distanceKm || Math.round(parsed.totalDistanceKm * 10) / 10,
            elevationGainM: state.course.elevationGainM || parsed.elevationGainM,
            elevationLossM: state.course.elevationLossM || parsed.elevationLossM,
          });
          return JSON.stringify({ success: true, distanceKm: parsed.totalDistanceKm, elevationGainM: parsed.elevationGainM, segments: parsed.segments.length });
        } catch (e) {
          state.warnings.push(`GPX parsing failed: ${e}`);
          return JSON.stringify({ error: `GPX parsing failed: ${e}` });
        }
      }

      case 'download_file': {
        const res = await fetch(input.url as string);
        if (!res.ok) return JSON.stringify({ error: `Failed: ${res.status}` });
        const buffer = await res.arrayBuffer();
        const filepath = path.join(outputDir, input.filename as string);
        fs.writeFileSync(filepath, Buffer.from(buffer));
        state.screenshots.push({ name: input.filename as string, path: filepath, description: `Downloaded: ${input.filename}` });
        return JSON.stringify({ success: true, path: filepath });
      }

      case 'click_download': {
        const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
        await page.click(input.selector as string, { timeout: 10000 });
        try {
          const download = await downloadPromise;
          const filename = download.suggestedFilename();
          const filepath = path.join(outputDir, filename);
          await download.saveAs(filepath);
          if (filename.endsWith('.gpx')) {
            const gpxContent = fs.readFileSync(filepath, 'utf-8');
            const parsed = parseGpxContent(gpxContent);
            Object.assign(state.course, {
              gpxUrl: filepath,
              gpxFilename: filename,
              hasGpx: true,
              segments: parsed.segments,
              elevationSparkline: parsed.elevationSparkline,
            });
            return JSON.stringify({ success: true, type: 'gpx', segments: parsed.segments.length });
          }
          state.screenshots.push({ name: filename, path: filepath, description: `Downloaded: ${filename}` });
          return JSON.stringify({ success: true, filename });
        } catch (e) {
          return JSON.stringify({ error: `Download failed: ${e}` });
        }
      }

      case 'extract_race_info':
        Object.assign(state.course, {
          name: input.name,
          distanceKm: input.distanceKm,
          elevationGainM: input.elevationGainM,
          elevationLossM: input.elevationLossM,
          location: input.location,
          country: input.country,
          year: input.year,
          raceStartTime: input.raceStartTime,
          cutoffTime: input.cutoffTime,
          description: input.description,
          difficulty: input.difficulty,
          itra: input.itraPoints || input.itraMountainLevel
            ? { points: input.itraPoints as number, mountainLevel: input.itraMountainLevel as number }
            : undefined,
        });
        return JSON.stringify({ success: true, name: input.name, distanceKm: input.distanceKm });

      case 'add_aid_station': {
        const station: AidStation = {
          km: input.km as number,
          name: input.name as string,
          elevation: input.elevation as number,
          type: input.type as 'water-only' | 'full-aid',
          isCustom: false,
          cutoffTime: input.cutoffTime as string | undefined,
          services: input.services as string[] | undefined,
          dropBag: input.dropBag as boolean | undefined,
        };
        state.course.aidStations = state.course.aidStations || [];
        state.course.aidStations.push(station);
        state.course.aidStations.sort((a, b) => a.km - b.km);
        return JSON.stringify({ success: true, count: state.course.aidStations.length });
      }

      case 'add_tag':
        state.course.tags = state.course.tags || [];
        if (!state.course.tags.includes(input.tag as string)) state.course.tags.push(input.tag as string);
        return JSON.stringify({ success: true, tags: state.course.tags });

      case 'finish': {
        state.course.slug = input.slug as string;
        state.course.screenshots = state.screenshots;
        const result: ScrapeResult = {
          success: state.errors.length === 0,
          course: state.course as ScrapedCourse,
          errors: state.errors,
          warnings: state.warnings,
        };
        const jsonPath = path.join(outputDir, `${input.slug}.json`);
        fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2));
        console.log('\n=== SCRAPE COMPLETE ===');
        console.log(`Output: ${outputDir}`);
        console.log(`JSON: ${jsonPath}`);
        console.log(`Screenshots: ${state.screenshots.length}, Aid stations: ${state.course.aidStations?.length || 0}, Segments: ${state.course.segments?.length || 0}`);
        return JSON.stringify({ success: true, path: jsonPath });
      }

      case 'wait':
        if (input.selector) await page.waitForSelector(input.selector as string, { timeout: 10000 });
        else await new Promise((r) => setTimeout(r, (input.ms as number) || 1000));
        return JSON.stringify({ success: true });

      case 'dismiss_overlays': {
        const removed = await page.evaluate(() => {
          let count = 0;
          const selectors = [
            '[id*="hs-"], [class*="hs-"], [id*="hubspot"], [class*="hubspot"]',
            '[id*="onetrust"], [class*="onetrust"], [id*="cookie"], [class*="cookie-banner"]',
            '[class*="modal-overlay"], [class*="popup-overlay"], [role="dialog"]',
          ];
          selectors.forEach((sel) => {
            document.querySelectorAll(sel).forEach((el) => { el.remove(); count++; });
          });
          document.querySelectorAll('div[style*="position: fixed"], div[style*="position:fixed"]').forEach((el) => {
            const rect = (el as HTMLElement).getBoundingClientRect();
            if (rect.width > window.innerWidth * 0.5 && rect.height > window.innerHeight * 0.5) {
              el.remove();
              count++;
            }
          });
          return count;
        });
        return JSON.stringify({ success: true, removed });
      }

      default:
        return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    state.warnings.push(`Tool ${name} failed: ${msg}`);
    return JSON.stringify({ error: msg });
  }
}

const SYSTEM_PROMPT = `You are a race data extraction agent for trail running events.

GOAL: Extract race data and save as JSON:
- Race info: name, distance, elevation, location, country
- Aid stations: km, name, elevation, type, cutoffs
- GPX file if available
- Screenshots of course profile

UTMB SITES STRATEGY:
1. Navigate to URL, take screenshot
2. Extract race info from visible content
3. Click "MAP + GPX" tab: button:has-text("MAP + GPX")
4. Find GPX link: a:has-text("EXPORT AS GPX")
5. Download GPX with download_gpx tool
6. Extract aid stations from page
7. Add tags (utmb, 100k, alpine, etc.)
8. Call finish() with slug

TIPS:
- Use button:has-text("text") or a:has-text("text") for selectors
- If clicks fail, call dismiss_overlays first
- GPX URLs are on Cloudinary: res.cloudinary.com/utmb-world/...

Call finish() when done.`;

async function run() {
  console.log('BonkMap Scraper');
  console.log(`URL: ${targetUrl}`);
  console.log(`Output: ${outputDir}\n`);

  browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  });

  for (const pattern of BLOCKED_PATTERNS) {
    await context.route(pattern, (route) => route.abort());
  }

  page = await context.newPage();
  page.on('load', async () => {
    await page?.evaluate(() => {
      document.querySelectorAll('[id*="hs-"], [class*="hs-"], [id*="onetrust"], [class*="onetrust"]').forEach((el) => el.remove());
    }).catch(() => {});
  });

  const messages: Anthropic.MessageParam[] = [
    {
      role: 'user',
      content: `Scrape race data from: ${targetUrl}\n\nExtract: name, distance, elevation, aid stations with cutoffs, GPX file, screenshots. Be thorough.`,
    },
  ];

  let running = true;
  while (running) {
    try {
      const response = await client.messages.create({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 4096,
        system: SYSTEM_PROMPT,
        tools,
        messages,
      });

      const assistantContent: Anthropic.ContentBlockParam[] = [];
      const toolResults: Anthropic.ToolResultBlockParam[] = [];

      for (const block of response.content) {
        if (block.type === 'text') {
          console.log('\nAgent:', block.text);
          assistantContent.push({ type: 'text', text: block.text });
        } else if (block.type === 'tool_use') {
          console.log(`[${block.name}]`, JSON.stringify(block.input).substring(0, 150));
          assistantContent.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
          const result = await executeTool(block.name, block.input as Record<string, unknown>);
          console.log(`→ ${result.substring(0, 150)}${result.length > 150 ? '...' : ''}`);
          toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: result });
          if (block.name === 'finish') running = false;
        }
      }

      messages.push({ role: 'assistant', content: assistantContent });
      if (toolResults.length > 0) messages.push({ role: 'user', content: toolResults });
      if (response.stop_reason === 'end_turn' && toolResults.length === 0) running = false;
    } catch (error) {
      console.error('Error:', error);
      state.errors.push(String(error));
      running = false;
    }
  }

  await browser.close();
  console.log('\n=== DONE ===');
}

run().catch(console.error);
