import { loadRuntimeConfig } from '../../../../backend/apps/expenses/dist-server/server/runtimeConfig.js'

loadRuntimeConfig(process.env, process.cwd())
console.log('Expenses production environment verified.')
