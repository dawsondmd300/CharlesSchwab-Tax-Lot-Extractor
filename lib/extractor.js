// Import utility functions when in Node.js environment
if (typeof module !== 'undefined' && module.exports) {
    const { log, delay, parseValue, parseDate, extractSymbolFromTitle, maskAccountId } = require('./utils');
    global.log = log;
    global.delay = delay;
    global.parseValue = parseValue;
    global.parseDate = parseDate;
    global.extractSymbolFromTitle = extractSymbolFromTitle;
    global.maskAccountId = maskAccountId;
}

function findNextStepButtons() {
    // During trading hours Schwab renders sdps-button[sdps-name="Next Steps"].
    // Outside trading hours the same per-row menu is rendered as
    // sdps-button[sdps-aria-label="Open Menu"] — fall back to that selector.
    let selector = 'sdps-button[sdps-name="Next Steps"]';
    if (document.querySelectorAll(selector).length === 0) {
        selector = 'sdps-button[sdps-aria-label="Open Menu"][size="x-small"]';
    }
    return Array.from(document.querySelectorAll(selector)).filter(button => {
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    });
}

function extractLotDetailsFromTable() {
    const table = document.getElementById('responsiveLotTable');
    if (!table) {
        log('Lot details table not found');
        return null;
    }
    
    const rows = table.querySelectorAll('tbody tr.data-row');
    const lots = [];
    
    rows.forEach(row => {
        const openDateCell = row.querySelector('th span');
        const qtyCell = row.querySelector('td[name="Qty"]');
        const priceCell = row.querySelector('td[name="Price"]');
        const cpsCell = row.querySelector('td[name="CPS"] span');
        const mktValCell = row.querySelector('td[name="MktVal"] span');
        const costBasisCell = row.querySelector('td[name="CostBasis"] span');
        const gainLossCell = row.querySelector('td[name="GainLoss"] span');
        const gainLossPercentCell = row.querySelector('td[name="GainLossPercent"] span');
        const holdPeriodCell = row.querySelector('td[name="HoldPeriod"] span');
        
        if (openDateCell && qtyCell && priceCell) {
            const lot = {
                open_date: parseDate(openDateCell.textContent),
                quantity: parseValue(qtyCell.textContent),
                price: parseValue(priceCell.textContent),
                cost_per_share: parseValue(cpsCell?.textContent),
                market_value: parseValue(mktValCell?.textContent),
                cost_basis: parseValue(costBasisCell?.textContent),
                gain_or_loss: parseValue(gainLossCell?.textContent),
                gain_or_loss_percentage: parseValue(gainLossPercentCell?.textContent),
                holding_period: holdPeriodCell?.textContent?.trim() || ''
            };
            lots.push(lot);
        }
    });
    
    return lots;
}

function getAccountIdFromElement(element) {
    const accountContainer = element.closest('tbody[id*="holdingsAccount_"]');
    return accountContainer ? accountContainer.id : 'holdingsAccount_unknown';
}

function getSymbolFromRow(element) {
    const row = element.closest('tr[data-symbol]');
    return row ? row.getAttribute('data-symbol') : 'unknown';
}

function createTaxLotEntry(taxLotData, accountId, symbol, lots) {
    if (!taxLotData[accountId]) {
        taxLotData[accountId] = [];
    }
    
    let symbolObj = taxLotData[accountId].find(item => item[symbol]);
    if (!symbolObj) {
        symbolObj = {};
        symbolObj[symbol] = [];
        taxLotData[accountId].push(symbolObj);
    }
    
    symbolObj[symbol] = symbolObj[symbol].concat(lots);
}

async function dismissOpenOverlay() {
    // Close the overlay if it is still marked open
    const overlay = document.getElementById('open-lot-overlay');
    if (overlay && overlay.classList.contains('sdps-modal--open')) {
        const closeButton = overlay.querySelector('.sdps-modal__close');
        if (closeButton) {
            closeButton.click();
            await delay(500);
        }
    }

    // Remove any lingering sdps-backdrop elements. Schwab's Angular code does not
    // always clean up the backdrop when the modal is closed programmatically —
    // it becomes an orphaned full-screen layer that intercepts every subsequent
    // click. The overlay element is already gone at this point so direct removal
    // is safe and correct.
    document.querySelectorAll('.sdps-backdrop').forEach(el => el.remove());
}

async function processLotDetails(accountId, symbol) {
    await delay(2000);

    const overlay = document.getElementById('open-lot-overlay');
    if (!overlay || !overlay.classList.contains('sdps-modal--open')) {
        throw new Error('Overlay not found or not open');
    }

    const titleElement = document.getElementById('open-lot-overlay-modal-title');
    if (!titleElement) {
        throw new Error('Title element not found');
    }

    const extractedSymbol = extractSymbolFromTitle(titleElement.textContent);
    if (!extractedSymbol) {
        throw new Error('Could not extract symbol from title');
    }

    if (extractedSymbol !== symbol) {
        throw new Error(`Symbol mismatch: expected ${symbol}, got ${extractedSymbol}`);
    }

    const lots = extractLotDetailsFromTable();
    if (!lots || lots.length === 0) {
        throw new Error(`No lot details found for ${symbol}`);
    }

    log(`Extracted ${lots.length} lots for ${symbol} in account ${maskAccountId(accountId)}`);

    const closeButton = overlay.querySelector('.sdps-modal__close');
    if (closeButton) {
        closeButton.click();
        await delay(500);
        // Remove any orphaned backdrop (see dismissOpenOverlay for explanation)
        document.querySelectorAll('.sdps-backdrop').forEach(el => el.remove());
    }

    return { lots, extractedSymbol };
}

async function clickLotDetails(button, processedButtons) {
    const symbol = getSymbolFromRow(button);
    const accountId = getAccountIdFromElement(button);
    const uniqueId = `${accountId}-${symbol}`;
    
    if (processedButtons.has(uniqueId)) {
        log(`Button for ${symbol} in account ${maskAccountId(accountId)} already processed, skipping`);
        return { success: false, processed: true };
    }
    
    // Dismiss any stale overlay from a prior failure before opening a new one
    await dismissOpenOverlay();

    log(`Clicking Next Steps button for: ${symbol} in account ${maskAccountId(accountId)}`);
    // Scroll the button into the viewport first — Schwab's Angular handler ignores
    // clicks on off-screen elements. Scrolling also triggers Angular to load live
    // quotes for the row, which causes a DOM re-render that replaces the button
    // node. We wait 1000ms after the scroll so that re-render completes, then
    // re-query the button from the live DOM before clicking.
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
    await delay(1000);

    // Re-query to get the live DOM node after any Angular re-render triggered
    // by scrolling this row into view.
    const liveButton = document.querySelector(
        `tr[data-symbol="${symbol}"] sdps-button[sdps-aria-label="Open Menu"]`
    ) || document.querySelector(
        `tr[data-symbol="${symbol}"] sdps-button[sdps-name="Next Steps"]`
    ) || button;

    // Remove any backdrops that Angular's change detection may have re-added
    // during the 1000ms settle delay above. dismissOpenOverlay() already ran at
    // the top of this function, but Angular can re-insert .sdps-backdrop elements
    // during its change detection cycle while we were waiting. Removing them here
    // — immediately before the click — ensures nothing intercepts it.
    document.querySelectorAll('.sdps-backdrop').forEach(el => el.remove());

    // DIAGNOSTIC: log what element sits at the button's click coordinates
    const clickTarget = liveButton.querySelector('button') || liveButton;
    const clickRect = clickTarget.getBoundingClientRect();
    const elAtPoint = document.elementFromPoint(
        clickRect.left + clickRect.width / 2,
        clickRect.top + clickRect.height / 2
    );
    log(`[DIAG] About to click ${symbol}. clickTarget tag=${clickTarget.tagName}, rect=${JSON.stringify({w:Math.round(clickRect.width),h:Math.round(clickRect.height)})}. elementFromPoint=${elAtPoint?.tagName}#${elAtPoint?.id}.${[...elAtPoint?.classList||[]].join('.')}`);

    // The sdps-button host element doesn't respond to programmatic clicks —
    // the actual clickable element is the inner <button> child.
    clickTarget.click();

    // DIAGNOSTIC: poll for #sdps-menu at 50ms, 300ms, and 1000ms to see if it
    // appears briefly (opens-then-closes) or never appears at all.
    await delay(50);
    const menu50 = document.getElementById('sdps-menu');
    log(`[DIAG] #sdps-menu at 50ms: ${menu50 ? `FOUND w=${Math.round(menu50.getBoundingClientRect().width)}` : 'NOT FOUND'}`);
    await delay(250);
    const menu300 = document.getElementById('sdps-menu');
    log(`[DIAG] #sdps-menu at 300ms: ${menu300 ? `FOUND w=${Math.round(menu300.getBoundingClientRect().width)}` : 'NOT FOUND'}`);
    await delay(700);
    const menu1000 = document.getElementById('sdps-menu');
    log(`[DIAG] #sdps-menu at 1000ms: ${menu1000 ? `FOUND w=${Math.round(menu1000.getBoundingClientRect().width)}` : 'NOT FOUND'}`);
    await delay(500);

    // Schwab uses #sdps-menu (replaces the old #nextStepsList).
    // The menu is only present in the DOM while open, so existence + visibility
    // is sufficient — no separate "show" class to check.
    const dropdown = document.getElementById('sdps-menu');
    const dropdownRect = dropdown?.getBoundingClientRect();
    if (!dropdown || !dropdownRect.width || !dropdownRect.height) {
        throw new Error('Dropdown not found or not open');
    }

    // Items are sdps-menu-item > div.sdps-menu__item > span.sdps-menu__item-text
    // (no <button> wrapper in the new markup — click the div menuitem instead)
    const lotDetailsSpan = Array.from(dropdown.querySelectorAll('span')).find(span =>
        span.textContent.trim() === 'Lot Details'
    );

    if (!lotDetailsSpan) {
        // Close the dropdown we just opened
        (liveButton.querySelector('button') || liveButton).click();
        await delay(500);
        throw new Error('Lot Details option not found');
    }

    log('Clicking Lot Details option');
    (lotDetailsSpan.closest('[role="menuitem"]') || lotDetailsSpan.closest('sdps-menu-item') || lotDetailsSpan).click();

    const result = await processLotDetails(accountId, symbol);
    processedButtons.add(uniqueId);

    return {
        success: true,
        processed: true,
        accountId,
        symbol,
        lots: result.lots
    };
}

// Export functions for testing
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        findNextStepButtons,
        extractLotDetailsFromTable,
        dismissOpenOverlay,
        processLotDetails,
        createTaxLotEntry,
        getAccountIdFromElement,
        getSymbolFromRow,
        clickLotDetails
    };
}