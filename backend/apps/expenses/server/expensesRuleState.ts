import { DELETED_ITEM_TYPE_NOTE, type Repository } from './repository.js'
import { builtInItemTypeSet, builtInRuleSet } from './ruleEngine.js'

export function makeRuleState(repository: Repository) {
    const customCategories = repository.customCategories()
    const categories = repository.effectiveRules()
    const customItemTypes = repository.itemTypes()
    const itemTypes = categories.item_types.filter((itemType) => itemType.note !== DELETED_ITEM_TYPE_NOTE)
    const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
    const baseKeys = new Set(builtInItemTypeSet().map((itemType) => itemType.key))
    const overriddenNames = new Set(customCategories.filter((entry) => Boolean(entry.original_name && baseNames.has(entry.original_name))).map((entry) => entry.name))
    const overriddenKeys = new Set(customItemTypes.map((entry) => entry.original_key || entry.key).filter((key) => baseKeys.has(key)))
    return { policy: categories.policy, categories: categories.categories.map((category) => ({ ...category, is_custom: !baseNames.has(category.name) && !overriddenNames.has(category.name), overridden: overriddenNames.has(category.name) })), item_types: itemTypes.map((itemType) => ({ ...itemType, is_custom: !baseKeys.has(itemType.key), overridden: overriddenKeys.has(itemType.key) })), context_resolvers: categories.context_resolvers }
  }
