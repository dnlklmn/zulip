import * as fs from "node:fs";

import type {Page} from "puppeteer";
import puppeteer from "puppeteer";

// Standalone: runs against the dev server (run-dev) rather than the
// Puppeteer test server.  Run with: node web/e2e-tests/_claude_icon_audit.test.ts
const realm_url = "http://localhost:9991/";
const out_dir = process.env["OUT_DIR"] ?? "var/icon-audit";
const window_size = {width: 1400, height: 1024};

declare const zulip_test: {get_stream_id: (name: string) => number | undefined};

async function wait_for_animations(page: Page): Promise<void> {
    await page.waitForFunction(() =>
        document
            .getAnimations()
            .every(
                (animation) =>
                    animation.playState !== "running" ||
                    animation.effect?.getComputedTiming().endTime === Infinity,
            ),
    );
    await page.evaluate(
        async () =>
            await new Promise((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
            }),
    );
}

const common = {
    async screenshot(page: Page, name: string): Promise<void> {
        await wait_for_animations(page);
        await page.screenshot({path: `${out_dir}/${name}.png`});
    },
    async get_stream_id(page: Page, name: string): Promise<number | undefined> {
        return await page.evaluate((name: string) => zulip_test.get_stream_id(name), name);
    },
};

async function post_form(
    page: Page,
    url: string,
    body: string,
    method = "POST",
): Promise<unknown> {
    return await page.evaluate(
        async (url: string, body: string, method: string) => {
            const csrf_token =
                document.querySelector<HTMLInputElement>('input[name="csrfmiddlewaretoken"]')
                    ?.value ?? "";
            const response = await fetch(url, {
                method,
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "X-CSRFToken": csrf_token,
                },
                body: method === "GET" ? undefined : body,
            });
            return await response.json();
        },
        url,
        body,
        method,
    );
}

async function close_up(page: Page, selector: string, name: string, pad = 60): Promise<void> {
    await wait_for_animations(page);
    const rect = await page.evaluate((selector: string) => {
        const elem = document.querySelector(selector);
        if (!elem) {
            return null;
        }
        const r = elem.getBoundingClientRect();
        return {x: r.x, y: r.y, width: r.width, height: r.height};
    }, selector);
    if (rect === null) {
        console.log(`MISSING for close-up: ${selector}`);
        return;
    }
    await page.screenshot({
        path: `${out_dir}/${name}.png`,
        clip: {
            x: Math.max(0, rect.x - pad * 3),
            y: Math.max(0, rect.y - pad),
            width: rect.width + pad * 6,
            height: rect.height + pad * 2,
        },
    });
}

async function reset_users_to_default(page: Page): Promise<void> {
    await page.goto(`${realm_url}#organization/organization-level-user-defaults`);
    await page.waitForSelector("#realm-user-default-settings .reset-user-setting-to-default", {
        visible: true,
    });

    const total = await page.evaluate(() => {
        const buttons = [
            ...document.querySelectorAll<HTMLElement>(
                "#realm-user-default-settings .reset-user-setting-to-default",
            ),
        ];
        for (const [index, button] of buttons.entries()) {
            button.dataset["auditIndex"] = String(index);
        }
        return buttons.length;
    });
    console.log(`reset-user-setting-to-default buttons rendered: ${total}`);

    let next = 0;
    let shot = 1;
    while (next < total) {
        const last_visible = await page.evaluate((next: number) => {
            const button = document.querySelector<HTMLElement>(`[data-audit-index="${next}"]`)!;
            if (!button.checkVisibility()) {
                return null;
            }
            const scroller = button.closest<HTMLElement>(".simplebar-content-wrapper")!;
            // Leave 150px above the button; the browser clamps at the bottom.
            scroller.scrollTop +=
                button.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 150;
            const visible_bottom = Math.min(
                scroller.getBoundingClientRect().bottom,
                scroller.closest<HTMLElement>(".overlay-content, .settings-overlay, #settings_overlay_container")
                    ?.getBoundingClientRect().bottom ?? window.innerHeight,
                window.innerHeight,
            );
            let last = next;
            for (const other of document.querySelectorAll<HTMLElement>("[data-audit-index]")) {
                const r = other.getBoundingClientRect();
                if (r.height > 0 && r.top >= 0 && r.bottom <= visible_bottom) {
                    last = Math.max(last, Number(other.dataset["auditIndex"]));
                }
            }
            return last;
        }, next);
        if (last_visible === null) {
            next += 1;
            continue;
        }
        const name = `icon-audit-reset-org-defaults-${String(shot).padStart(2, "0")}`;
        await common.screenshot(page, name);
        console.log(`${name}: buttons ${next}..${last_visible}`);
        next = last_visible + 1;
        shot += 1;
    }

    await page.evaluate(() => {
        document.querySelector('[data-audit-index="0"]')!.scrollIntoView({block: "center"});
    });
    await close_up(page, '[data-audit-index="0"]', "icon-audit-reset-org-defaults-closeup");
}

async function reset_channel_notifications(page: Page): Promise<void> {
    const stream_id = await common.get_stream_id(page, "Verona");
    const result = await post_form(
        page,
        "/json/users/me/subscriptions/properties",
        "subscription_data=" +
            encodeURIComponent(
                JSON.stringify([{stream_id, property: "desktop_notifications", value: true}]),
            ),
    );
    console.log("subscription property:", JSON.stringify(result));

    await page.goto(`${realm_url}#settings/notifications`);
    const row = "#stream-specific-notify-table .stream-notifications-row";
    await page.waitForSelector(row, {visible: true});
    await page.evaluate((row: string) => {
        document.querySelector(row)!.scrollIntoView({block: "center"});
    }, row);
    await page.hover(`${row} .stream-controls`);
    await page.waitForFunction(
        () =>
            getComputedStyle(document.querySelector(".reset_stream_notifications")!).opacity ===
            "1",
    );
    await common.screenshot(page, "icon-audit-reset-channel-notifications");
    await close_up(
        page,
        ".reset_stream_notifications",
        "icon-audit-reset-channel-notifications-closeup",
    );
    const reverted = await post_form(
        page,
        "/json/users/me/subscriptions/properties",
        "subscription_data=" +
            encodeURIComponent(
                JSON.stringify([{stream_id, property: "desktop_notifications", value: false}]),
            ),
    );
    console.log("reverted subscription property:", JSON.stringify(reverted));
}

async function refresh_bot_api_key(page: Page): Promise<void> {
    const existing = (await post_form(page, "/json/bots", "", "GET")) as {
        bots: {user_id: number; is_active: boolean; full_name: string}[];
    };
    console.log("existing bots:", JSON.stringify(existing).slice(0, 300));
    const env_bot_id = process.env["BOT_ID"];
    const own_bot =
        env_bot_id === undefined
            ? existing.bots.find((bot) => bot.is_active)
            : {user_id: Number(env_bot_id), is_active: true, full_name: "from BOT_ID"};
    let created = false;
    let result: {user_id: number};
    if (own_bot) {
        result = {user_id: own_bot.user_id};
        console.log("using existing bot:", own_bot.full_name);
    } else {
        result = (await post_form(
            page,
            "/json/bots",
            "full_name=Icon+audit+bot&short_name=icon-audit&bot_type=1",
        )) as {user_id: number};
        created = true;
        console.log("created bot:", JSON.stringify(result));
    }
    await page.goto(realm_url);
    await page.reload({waitUntil: "networkidle2"});
    await page.goto(`${realm_url}#user/${result.user_id}`);
    const manage_tab = "[data-tab-key='manage-profile-tab']";
    await page.waitForSelector(manage_tab, {visible: true});
    await page.click(manage_tab);
    await page.waitForSelector("#bot-edit-form .show-api-key", {visible: true});
    await page.click("#bot-edit-form .show-api-key");
    await page.waitForSelector(".bot-modal-regenerate-bot-api-key", {visible: true});
    await common.screenshot(page, "icon-audit-refresh-bot-api-key");
    await close_up(
        page,
        ".bot-modal-regenerate-bot-api-key",
        "icon-audit-refresh-bot-api-key-closeup",
    );
    if (created) {
        const removed = await post_form(page, `/json/bots/${result.user_id}`, "", "DELETE");
        console.log("deactivated created bot:", JSON.stringify(removed));
    }
}

async function refresh_failed_message(page: Page): Promise<void> {
    await page.goto(realm_url);
    await page.reload({waitUntil: "networkidle2"});
    const stream_id = await common.get_stream_id(page, "Verona");
    await page.goto(`${realm_url}#narrow/channel/${stream_id}-Verona`);
    await page.waitForSelector(".message-list .message_row", {visible: true});

    await page.setRequestInterception(true);
    page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/json/messages")) {
            void request.respond({
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({
                    result: "error",
                    msg: "Simulated failure",
                    code: "BAD_REQUEST",
                }),
            });
        } else {
            void request.continue();
        }
    });

    await page.keyboard.press("KeyR");
    await page.waitForSelector("#compose-textarea", {visible: true});
    await page.type("#compose-textarea", "This message will fail to send");
    await page.click("#compose-send-button");
    await page.waitForSelector(".refresh-failed-message", {visible: true});
    await common.screenshot(page, "icon-audit-refresh-failed-message");
    await close_up(page, ".refresh-failed-message", "icon-audit-refresh-failed-message-closeup");
    await page.click(".remove-failed-message");
    await page.setRequestInterception(false);
}

async function icon_audit(page: Page): Promise<void> {
    await page.setViewport({...window_size, deviceScaleFactor: 2});
    await page.goto(`${realm_url}devlogin/`);
    await Promise.all([
        page.waitForNavigation(),
        page.click('[value="desdemona@zulip.com"]'),
    ]);
    await page.waitForSelector("#left-sidebar", {visible: true});

    await reset_users_to_default(page);
    await reset_channel_notifications(page);
    await refresh_bot_api_key(page);
    await refresh_failed_message(page);
}

fs.mkdirSync(out_dir, {recursive: true});
const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", `--window-size=${window_size.width},${window_size.height}`],
});
try {
    const page = await browser.newPage();
    page.on("pageerror", (error) => {
        console.log("PAGE ERROR:", error);
    });
    try {
        await icon_audit(page);
    } catch (error) {
        await page.screenshot({path: `${out_dir}/_failure.png`});
        throw error;
    }
} finally {
    await browser.close();
}
