import assert from 'node:assert/strict'

/** Read actual computed colors from the rendered application, including ancestor backgrounds. */
async function sample(page, selectors) {
  return page.evaluate((selectors) => {
    const parse = (value) => {
      if (!value) return null
      const rgb = value.match(/^rgba?\((.+)\)$/i)
      if (rgb) {
        const parts = rgb[1].replace(/,/g, ' ').replace('/', ' ').trim().split(/\s+/)
        const n = parts.slice(0, 3).map(part => part.endsWith('%') ? Number.parseFloat(part) * 2.55 : Number.parseFloat(part))
        const alpha = parts[3] === undefined ? 1 : Number.parseFloat(parts[3])
        return n.every(Number.isFinite) && Number.isFinite(alpha) ? [...n, alpha] : null
      }
      const srgb = value.match(/^color\(srgb\s+(.+)\)$/i)
      if (srgb) {
        const parts = srgb[1].replace('/', ' ').trim().split(/\s+/).map(Number)
        return parts.slice(0, 3).every(Number.isFinite) ? [parts[0] * 255, parts[1] * 255,
          parts[2] * 255, Number.isFinite(parts[3]) ? parts[3] : 1] : null
      }
      return null
    }
    const over = (top, bottom) => {
      const alpha = top[3] + bottom[3] * (1 - top[3])
      if (!alpha) return [0, 0, 0, 0]
      return [0, 1, 2].map(i => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha).concat(alpha)
    }
    const bg = (element) => {
      let result = [0, 0, 0, 0]
      for (let node = element; node instanceof Element; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor)
        if (color) result = over(result, color)
      }
      return over(result, [255, 255, 255, 1])
    }
    const luminance = color => {
      const channels = color.slice(0, 3).map(value => {
        const x = value / 255
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
      })
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
    }
    const ratio = (a, b) => {
      const hi = Math.max(luminance(a), luminance(b)), lo = Math.min(luminance(a), luminance(b))
      return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2))
    }
    const readable = color => color ? color.slice(0, 3).map(n => Math.round(n)) : null
    return Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
      const element = [...document.querySelectorAll(selector)].find(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      })
      if (!element) return [name, { applicable: false, reason: 'No visible matching control on this workspace view', selector }]
      const style = getComputedStyle(element), background = bg(element)
      const foreground = parse(style.color)
      const border = parse(style.borderTopColor)
      const outline = parse(style.outlineColor)
      const stroke = element instanceof SVGElement ? parse(style.stroke) ?? parse(style.color) : null
      const parentBackground = bg(element.parentElement || element)
      const checkboxRoot = element.closest('[role="checkbox"]')
      const disabled = element.matches(':disabled,[aria-disabled="true"]') ||
        Boolean(checkboxRoot?.matches(':disabled,[aria-disabled="true"]'))
      const readOnly = element.matches('[readonly],[aria-readonly="true"]') ||
        Boolean(checkboxRoot?.matches('[readonly],[aria-readonly="true"]'))
      const ink = foreground ? over(foreground, background) : null
      const borderVisible = style.borderTopStyle !== 'none' && Number.parseFloat(style.borderTopWidth) > 0 && border?.[3] > 0
      const outlineVisible = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0 && outline?.[3] > 0
      return [name, { applicable: true, selector, disabled, readOnly,
        rawForeground: style.color, rawBackground: style.backgroundColor,
        rawBorder: style.borderTopColor, parentBackground: readable(parentBackground),
        rawStroke: element instanceof SVGElement ? style.stroke : null,
        mark: stroke ? readable(over(stroke, background)) : null,
        markRatio: stroke ? ratio(over(stroke, background), background) : null,
        foreground: readable(ink), background: readable(background),
        textRatio: ink ? ratio(ink, background) : null,
        border: borderVisible ? readable(over(border, parentBackground)) : null,
        borderRatio: borderVisible ? ratio(over(border, parentBackground), parentBackground) : null,
        outline: outlineVisible ? readable(over(outline, parentBackground)) : null,
        outlineRatio: outlineVisible ? ratio(over(outline, parentBackground), parentBackground) : null,
        outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth,
      }]
    }))
  }, selectors)
}

const checkboxMarkSelectors = {
  checkedMarkPlain: '.trada-checkbox--checked:not(.trada-checkbox--with-content) .trada-checkbox__indicator svg',
  checkedMarkWithContent: '.trada-checkbox--checked.trada-checkbox--with-content .trada-checkbox__indicator svg',
  mixedMarkPlain: '.trada-checkbox--mixed:not(.trada-checkbox--with-content) .trada-checkbox__indicator svg',
  mixedMarkWithContent: '.trada-checkbox--mixed.trada-checkbox--with-content .trada-checkbox__indicator svg',
}

export async function checkCheckboxMarks(page, required = []) {
  const marks = await sample(page, checkboxMarkSelectors)
  for (const name of required) assert.ok(marks[name]?.applicable, `${name}: required visible checkbox mark missing`)
  for (const [name, value] of Object.entries(marks)) {
    if (!value.applicable || value.disabled || value.readOnly) continue
    assert.ok(value.markRatio >= 3,
      `${name}: checkbox SVG stroke contrast ${value.markRatio} < 3 ${JSON.stringify(value)}`)
  }
  return marks
}

export async function checkContrast(page, width, theme, openPicker) {
  const base = await sample(page, {
    text: '.sidebar-user-menu__identity strong, .mobile-menu__identity strong, main h1, h1',
    button: '.sidebar-user-menu__trigger, .mobile-menu-toggle, .primary-button',
    // The plain control paints its border on the button; the with-content
    // variant paints it on the indicator child. Sample the visible edge itself.
    checkbox: '.trada-checkbox--with-content .trada-checkbox__indicator, .trada-checkbox:not(.trada-checkbox--with-content), input[type="checkbox"]',
  })
  await openPicker(page, width)
  const selected = page.getByRole('menuitemradio', { checked: true })
  await page.keyboard.press('Shift')
  await selected.focus()
  const picker = await sample(page, { selectedTheme: '.theme-selector__choice[aria-checked="true"]',
    focus: '.theme-selector__choice[aria-checked="true"]:focus-visible' })
  if (width === 390) await page.locator('.mobile-menu-toggle').click()
  else await page.keyboard.press('Escape')
  if (width === 1366) {
    await page.locator('.sidebar-app-switch__summary').hover()
    await page.locator('.sidebar-app-switch__menu').waitFor({ state: 'visible' })
  }
  else await page.locator('.mobile-menu-toggle').click()
  const navigation = await sample(page, { sidebarActive: width === 1366
    ? '.sidebar-app-switch__option[aria-current="page"]' : '.mobile-menu__item[aria-current="page"]',
  mobileLocalActive: width === 390 ? '.mobile-menu .nav-item[aria-current="page"]' : ':not(*)' })
  if (width === 390) await page.locator('.mobile-menu-toggle').click()
  else await page.keyboard.press('Escape')
  let userMenuFocus = { applicable: false, reason: 'Desktop sidebar trigger is not rendered in narrow layout' }
  if (width === 1366) {
    await page.keyboard.press('Shift')
    await page.getByRole('button', { name: '用户菜单', exact: true }).focus()
    userMenuFocus = (await sample(page, { userMenuFocus: '.sidebar-user-menu__trigger:focus-visible' })).userMenuFocus
  }
  const measurements = { theme, ...base, ...picker, ...navigation, userMenuFocus }
  Object.assign(measurements, await checkCheckboxMarks(page))
  for (const name of ['text', 'selectedTheme', 'sidebarActive']) {
    const value = measurements[name]
    assert.ok(value.applicable, `${theme}: ${name} contrast sample missing`)
    assert.ok(value.textRatio >= 4.5, `${theme}: ${name} text contrast ${value.textRatio} < 4.5 ${JSON.stringify(value)}`)
  }
  if (measurements.mobileLocalActive.applicable) {
    const value = measurements.mobileLocalActive
    assert.ok(value.textRatio >= 4.5,
      `${theme}: mobileLocalActive text contrast ${value.textRatio} < 4.5 ${JSON.stringify(value)}`)
  }
  assert.ok(measurements.button.applicable, `${theme}: button contrast sample missing`)
  assert.ok(measurements.button.textRatio >= (width === 390 ? 3 : 4.5),
    `${theme}: button text/icon contrast ${measurements.button.textRatio} below threshold`)
  for (const name of ['checkbox', 'selectedTheme']) {
    const value = measurements[name]
    if (!value.applicable || value.disabled || value.readOnly) continue
    assert.ok(value.borderRatio >= 3,
      `${theme}: ${name} control border contrast ${value.borderRatio} < 3 ${JSON.stringify(value)}`)
  }
  assert.ok(measurements.focus.applicable, `${theme}: focused selected theme choice missing ${JSON.stringify(picker)}`)
  assert.ok(measurements.focus.outlineRatio >= 3,
    `${theme}: focus outline contrast ${measurements.focus.outlineRatio} < 3`)
  if (width === 1366) {
    assert.ok(measurements.userMenuFocus.applicable, `${theme}: focused user menu trigger missing`)
    assert.ok(measurements.userMenuFocus.outlineRatio >= 3,
      `${theme}: user menu focus outline contrast ${measurements.userMenuFocus.outlineRatio} < 3`)
  }
  return measurements
}
