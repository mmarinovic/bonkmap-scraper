# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Install dependencies
bun install
npx playwright install chromium

# Run scraper
export ANTHROPIC_API_KEY=your_key
bun run start <race-url>

# Example
bun run start https://montblanc.utmb.world/races/ccc
```

## Architecture

This is an AI-powered browser scraper that uses Claude as an autonomous agent to extract trail running race data from websites.

**Core flow (`src/index.ts`):**
1. Launches visible Chrome via Playwright
2. Defines a set of tools (navigate, click, screenshot, download_gpx, etc.)
3. Sends the target URL to Claude with a system prompt containing scraping strategy
4. Claude autonomously calls tools to navigate, extract data, and download files
5. Tool results are fed back to Claude in an agentic loop until `finish()` is called
6. Outputs JSON + GPX + screenshots to `output/YYYY-MM-DD/`

**Key components:**
- `src/index.ts` - Main entry point, browser setup, tool definitions, agent loop
- `src/gpx-parser.ts` - Parses GPX files into segments with distance/elevation data using haversine formula
- `src/types.ts` - TypeScript interfaces for ScrapedCourse, AidStation, CourseSegment

**Tool pattern:** Each tool is defined as an Anthropic tool schema, implemented in the `executeTool` switch statement. Tools interact with Playwright's Page object and update shared `state` object.

**Blocking pattern:** Uses route blocking (`BLOCKED_PATTERNS`) to prevent tracking scripts (HubSpot, OneTrust) from interfering with scraping. Also auto-removes overlay elements on page load.

## Output Structure

Scraped data goes to `output/YYYY-MM-DD/`:
- `{slug}.json` - Race data with aid stations, segments, tags
- `course.gpx` - Downloaded GPX file
- `*.png` - Screenshots captured during scraping
