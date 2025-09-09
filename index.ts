import { Bot, Context, InlineKeyboard } from 'grammy';
import * as dotenv from 'dotenv';
import Fuse from 'fuse.js';
import fetch from 'node-fetch';

dotenv.config();

const BOT_TOKEN = process.env.BOT_TOKEN;

if (!BOT_TOKEN) {
  console.error('BOT_TOKEN is required! Please add it to your .env file.');
  process.exit(1);
}

// Data Interfaces
interface Item {
  id: string;
  name: string;
  category: string;
  supplier: string;
  team: 'BAR' | 'KITCHEN';
}

interface CartItem {
  item: Item;
  quantity: number;
  disabled: boolean;
}

interface UserSession {
  userId: number;
  team?: 'BAR' | 'KITCHEN';
  cart: CartItem[];
  currentCategory?: string;
  lastMessageId?: number;
}

// Global Data Storage
let barItems: Item[] = [];
let kitchenItems: Item[] = [];
let userSessions = new Map<number, UserSession>();

// Fuzzy Search Setup
const fuseOptions = {
  keys: ['name', 'category', 'supplier'],
  threshold: 0.4,
  includeScore: true
};

let barFuse: Fuse<Item>;
let kitchenFuse: Fuse<Item>;

// Helper Functions
function getUserSession(userId: number): UserSession {
  if (!userSessions.has(userId)) {
    userSessions.set(userId, {
      userId,
      cart: []
    });
  }
  return userSessions.get(userId)!;
}

function getItemsByTeam(team: 'BAR' | 'KITCHEN'): Item[] {
  return team === 'BAR' ? barItems : kitchenItems;
}

function getCategoriesForTeam(team: 'BAR' | 'KITCHEN'): string[] {
  const items = getItemsByTeam(team);
  const categories = [...new Set(items.map(item => item.category))];
  return categories.sort();
}

function getItemsByCategory(team: 'BAR' | 'KITCHEN', category: string): Item[] {
  const items = getItemsByTeam(team);
  return items.filter(item => item.category === category);
}

// Google Sheets Data Fetching
async function fetchSheetData(): Promise<void> {
  try {
    console.log('Fetching data from both BAR and KITCHEN sheets...');
    
    // URLs for both sheets
    const kitchenUrl = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vR6pvoC1_qFJe4TkOwcyIiQImVT2g018lOCS-CRuoMceGsg9WJaF6n7eaSlTgTQh4058fTWrEJcV_rD/pub?output=csv&gid=0'; // Kitchen sheet
    const barUrl = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vR6pvoC1_qFJe4TkOwcyIiQImVT2g018lOCS-CRuoMceGsg9WJaF6n7eaSlTgTQh4058fTWrEJcV_rD/pub?output=csv&gid=1'; // Bar sheet (assuming different GID)
    
    // Fetch kitchen data
    const kitchenResponse = await fetch(kitchenUrl);
    if (kitchenResponse.ok) {
      const kitchenCsv = await kitchenResponse.text();
      kitchenItems = parseSheetData(kitchenCsv, 'KITCHEN');
      console.log(`Loaded ${kitchenItems.length} kitchen items`);
    }
    
    // Try to fetch bar data (may not exist yet)
    try {
      const barResponse = await fetch(barUrl);
      if (barResponse.ok) {
        const barCsv = await barResponse.text();
        barItems = parseSheetData(barCsv, 'BAR');
        console.log(`Loaded ${barItems.length} bar items`);
      }
    } catch (error) {
      console.log('Bar sheet not found, using sample bar data');
      // Add some sample bar items
      barItems = [
        { id: 'bar1', name: '🍷Red Wine', category: 'wines', supplier: 'wine shop', team: 'BAR' },
        { id: 'bar2', name: '🥃Whiskey', category: 'spirits', supplier: 'liquor store', team: 'BAR' },
        { id: 'bar3', name: '🍸Gin', category: 'spirits', supplier: 'liquor store', team: 'BAR' },
        { id: 'bar4', name: '🍺Beer', category: 'beer', supplier: 'brewery', team: 'BAR' },
        { id: 'bar5', name: '🥂Champagne', category: 'wines', supplier: 'wine shop', team: 'BAR' }
      ];
    }
    
    // Initialize fuzzy search
    kitchenFuse = new Fuse(kitchenItems, fuseOptions);
    barFuse = new Fuse(barItems, fuseOptions);
    
    console.log(`Total items loaded: Kitchen (${kitchenItems.length}), Bar (${barItems.length})`);
    
  } catch (error) {
    console.error('Error fetching sheet data:', error);
  }
}

function parseSheetData(csvData: string, team: 'BAR' | 'KITCHEN'): Item[] {
  const items: Item[] = [];
  const lines = csvData.split(/\r?\n/);
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.includes('SUPPLIER,CATEGORY,ITEMS')) continue;
    
    const parts = line.split(',');
    if (parts.length >= 3) {
      const supplier = parts[0].trim();
      const category = parts[1].trim();
      const itemName = parts.slice(2).join(',').trim();
      
      if (supplier && category && itemName) {
        items.push({
          id: `${team.toLowerCase()}_${i}`,
          name: itemName,
          category: category,
          supplier: supplier,
          team: team
        });
      }
    }
  }
  
  return items;
}

// Create Bot Instance
const bot = new Bot(BOT_TOKEN);

// Welcome & Team Selection
bot.command('start', async (ctx) => {
  const session = getUserSession(ctx.from!.id);
  
  const welcomeKeyboard = new InlineKeyboard()
    .text('🍴 KITCHEN Team', 'select_team:KITCHEN')
    .text('🍹 BAR Team', 'select_team:BAR');
  
  await ctx.reply(
    '🏪 **Welcome to KALI Easy Order!**\n\n' +
    'Choose your team to get started with ordering supplies in your language.\n\n' +
    '🍴 **KITCHEN** - Food ingredients, cooking supplies, utensils\n' +
    '🍹 **BAR** - Beverages, bar tools, glassware\n\n' +
    'Select your team:',
    {
      reply_markup: welcomeKeyboard,
      parse_mode: 'Markdown'
    }
  );
});

// Team Selection Handler
bot.callbackQuery(/select_team:(.+)/, async (ctx) => {
  const team = ctx.match[1] as 'BAR' | 'KITCHEN';
  const session = getUserSession(ctx.from!.id);
  session.team = team;
  
  // Auto-invite to team channel
  const channelUrl = team === 'KITCHEN' 
    ? 'https://t.me/c/3049165819/5' 
    : 'https://t.me/c/3049165819/14';
  
  const teamEmoji = team === 'KITCHEN' ? '🍴' : '🍹';
  
  await ctx.editMessageText(
    `${teamEmoji} **Welcome to ${team} Team!**\n\n` +
    `Join your team channel: [${team} Channel](${channelUrl})\n\n` +
    'Use the menu below to browse categories and manage your orders:',
    {
      parse_mode: 'Markdown',
      reply_markup: getMainMenuKeyboard()
    }
  );
  
  // Set up reply keyboard for navigation
  await ctx.reply(
    'Navigation Menu:',
    {
      reply_markup: {
        keyboard: [
          [{ text: '📂 Categories' }, { text: '🔍 Search' }],
          [{ text: '🛒 Cart' }, { text: '🔄 Refresh' }]
        ],
        resize_keyboard: true
      }
    }
  );
  
  await showCategories(ctx, team);
});

// Main Menu Keyboard
function getMainMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('📂 Browse Categories', 'show_categories')
    .text('🔍 Search Items', 'search_items').row()
    .text('🛒 View Cart', 'show_cart')
    .text('🔄 Refresh Data', 'refresh_data');
}

// Category Display
async function showCategories(ctx: any, team: 'BAR' | 'KITCHEN') {
  const categories = getCategoriesForTeam(team);
  const keyboard = new InlineKeyboard();
  
  categories.forEach(category => {
    keyboard.text(`📁 ${category}`, `category:${category}`).row();
  });
  
  keyboard.text('🔙 Back to Menu', 'main_menu');
  
  const teamEmoji = team === 'KITCHEN' ? '🍴' : '🍹';
  const message = `${teamEmoji} **${team} Categories**\n\nSelect a category to view items:`;
  
  if (ctx.callbackQuery) {
    await ctx.editMessageText(message, {
      reply_markup: keyboard,
      parse_mode: 'Markdown'
    });
  } else {
    await ctx.reply(message, {
      reply_markup: keyboard,
      parse_mode: 'Markdown'
    });
  }
}

// Category Items Display
bot.callbackQuery(/category:(.+)/, async (ctx) => {
  const category = ctx.match[1];
  const session = getUserSession(ctx.from!.id);
  
  if (!session.team) {
    await ctx.answerCallbackQuery('Please select a team first using /start');
    return;
  }
  
  session.currentCategory = category;
  const items = getItemsByCategory(session.team, category);
  
  if (items.length === 0) {
    await ctx.editMessageText(
      `📁 **${category}**\n\nNo items found in this category.`,
      {
        reply_markup: new InlineKeyboard().text('🔙 Back to Categories', 'show_categories'),
        parse_mode: 'Markdown'
      }
    );
    return;
  }
  
  // Compact display: show items as clickable links
  let message = `📁 **${category}**\n\n`;
  const keyboard = new InlineKeyboard();
  
  items.forEach((item, index) => {
    message += `• ${item.name}\n`;
    keyboard.text(`${index + 1}. ${item.name.substring(0, 25)}${item.name.length > 25 ? '...' : ''}`, `item:${item.id}`);
    if ((index + 1) % 2 === 0) keyboard.row(); // 2 items per row
  });
  
  if (items.length % 2 !== 0) keyboard.row(); // Handle odd number of items
  keyboard.text('🔙 Back to Categories', 'show_categories');
  
  await ctx.editMessageText(message, {
    reply_markup: keyboard,
    parse_mode: 'Markdown'
  });
});

// Individual Item Display
bot.callbackQuery(/item:(.+)/, async (ctx) => {
  const itemId = ctx.match[1];
  const session = getUserSession(ctx.from!.id);
  
  const allItems = [...barItems, ...kitchenItems];
  const item = allItems.find(i => i.id === itemId);
  
  if (!item) {
    await ctx.answerCallbackQuery('Item not found');
    return;
  }
  
  const cartItem = session.cart.find(ci => ci.item.id === itemId);
  const inCart = cartItem ? `(${cartItem.quantity} in cart)` : '';
  
  const keyboard = new InlineKeyboard()
    .text('➕ Add to Cart', `add_cart:${itemId}`)
    .text('🛒 View Cart', 'show_cart').row()
    .text('🔙 Back to Category', `category:${session.currentCategory || item.category}`);
  
  await ctx.editMessageText(
    `**${item.name}** ${inCart}\n\n` +
    `📂 Category: ${item.category}\n` +
    `🏪 Supplier: ${item.supplier}`,
    {
      reply_markup: keyboard,
      parse_mode: 'Markdown'
    }
  );
});

// Add to Cart
bot.callbackQuery(/add_cart:(.+)/, async (ctx) => {
  const itemId = ctx.match[1];
  const session = getUserSession(ctx.from!.id);
  
  const allItems = [...barItems, ...kitchenItems];
  const item = allItems.find(i => i.id === itemId);
  
  if (!item) {
    await ctx.answerCallbackQuery('Item not found');
    return;
  }
  
  // Find existing cart item or create new one
  let cartItem = session.cart.find(ci => ci.item.id === itemId);
  if (cartItem) {
    cartItem.quantity += 1;
    cartItem.disabled = false;
  } else {
    session.cart.push({
      item: item,
      quantity: 1,
      disabled: false
    });
  }
  
  await ctx.answerCallbackQuery(`✅ Added ${item.name} to cart!`);
  
  // Update the item display to show new cart status
  const updatedCartItem = session.cart.find(ci => ci.item.id === itemId)!;
  
  const keyboard = new InlineKeyboard()
    .text('➕ Add More', `add_cart:${itemId}`)
    .text('🛒 View Cart', 'show_cart').row()
    .text('🔙 Back to Category', `category:${session.currentCategory || item.category}`);
  
  await ctx.editMessageText(
    `**${item.name}** (${updatedCartItem.quantity} in cart)\n\n` +
    `📂 Category: ${item.category}\n` +
    `🏪 Supplier: ${item.supplier}`,
    {
      reply_markup: keyboard,
      parse_mode: 'Markdown'
    }
  );
});

// Show Cart
bot.callbackQuery('show_cart', async (ctx) => {
  await showCart(ctx);
});

async function showCart(ctx: any) {
  const session = getUserSession(ctx.from!.id);
  
  if (session.cart.length === 0) {
    await ctx.editMessageText(
      '🛒 **Your Cart is Empty**\n\nAdd items from categories to start building your order.',
      {
        reply_markup: new InlineKeyboard().text('📂 Browse Categories', 'show_categories'),
        parse_mode: 'Markdown'
      }
    );
    return;
  }
  
  let message = '🛒 **Your Cart**\n\n';
  const keyboard = new InlineKeyboard();
  
  session.cart.forEach((cartItem, index) => {
    const status = cartItem.disabled ? '❌' : '✅';
    message += `${status} ${cartItem.item.name} (${cartItem.quantity})\n`;
    
    if (!cartItem.disabled) {
      keyboard.text(`➕ ${index + 1}`, `cart_add:${index}`)
               .text(`➖ ${index + 1}`, `cart_remove:${index}`)
               .text(`❌ ${index + 1}`, `cart_disable:${index}`).row();
    } else {
      keyboard.text(`🔄 Enable ${index + 1}`, `cart_enable:${index}`).row();
    }
  });
  
  keyboard.text('📂 Continue Shopping', 'show_categories')
           .text('🗑️ Clear Cart', 'clear_cart').row()
           .text('🔙 Main Menu', 'main_menu');
  
  const total = session.cart.filter(item => !item.disabled).length;
  message += `\n**Active Items: ${total}**`;
  
  await ctx.editMessageText(message, {
    reply_markup: keyboard,
    parse_mode: 'Markdown'
  });
}

// Cart Management
bot.callbackQuery(/cart_add:(\d+)/, async (ctx) => {
  const index = parseInt(ctx.match[1]);
  const session = getUserSession(ctx.from!.id);
  
  if (session.cart[index]) {
    session.cart[index].quantity += 1;
    await ctx.answerCallbackQuery(`✅ Increased quantity`);
    await showCart(ctx);
  }
});

bot.callbackQuery(/cart_remove:(\d+)/, async (ctx) => {
  const index = parseInt(ctx.match[1]);
  const session = getUserSession(ctx.from!.id);
  
  if (session.cart[index] && session.cart[index].quantity > 1) {
    session.cart[index].quantity -= 1;
    await ctx.answerCallbackQuery(`➖ Decreased quantity`);
  } else if (session.cart[index]) {
    session.cart[index].disabled = true;
    await ctx.answerCallbackQuery(`❌ Item disabled`);
  }
  await showCart(ctx);
});

bot.callbackQuery(/cart_disable:(\d+)/, async (ctx) => {
  const index = parseInt(ctx.match[1]);
  const session = getUserSession(ctx.from!.id);
  
  if (session.cart[index]) {
    session.cart[index].disabled = true;
    await ctx.answerCallbackQuery(`❌ Item disabled`);
    await showCart(ctx);
  }
});

bot.callbackQuery(/cart_enable:(\d+)/, async (ctx) => {
  const index = parseInt(ctx.match[1]);
  const session = getUserSession(ctx.from!.id);
  
  if (session.cart[index]) {
    session.cart[index].disabled = false;
    await ctx.answerCallbackQuery(`✅ Item enabled`);
    await showCart(ctx);
  }
});

// Main Menu Callbacks
bot.callbackQuery('show_categories', async (ctx) => {
  const session = getUserSession(ctx.from!.id);
  if (session.team) {
    await showCategories(ctx, session.team);
  }
});

bot.callbackQuery('main_menu', async (ctx) => {
  await ctx.editMessageText(
    '🏪 **KALI Easy Order - Main Menu**',
    {
      reply_markup: getMainMenuKeyboard(),
      parse_mode: 'Markdown'
    }
  );
});

// Text Message Handlers (Reply Keyboard)
bot.on('message:text', async (ctx) => {
  const session = getUserSession(ctx.from!.id);
  const text = ctx.message.text;
  
  switch (text) {
    case '📂 Categories':
      if (session.team) {
        await showCategories(ctx, session.team);
      } else {
        await ctx.reply('Please select a team first using /start');
      }
      break;
      
    case '🛒 Cart':
      await showCart(ctx);
      break;
      
    case '🔍 Search':
      await ctx.reply(
        'Use inline search: @yourbotname [search term]\n\nExample: @yourbotname pasta',
        { parse_mode: 'Markdown' }
      );
      break;
      
    case '🔄 Refresh':
      await fetchSheetData();
      await ctx.reply('✅ Data refreshed!');
      break;
      
    default:
      await ctx.reply(
        'Use the menu buttons or /start to begin ordering!',
        { parse_mode: 'Markdown' }
      );
  }
});

// Enhanced Inline Search (Team-scoped)
bot.inlineQuery(/.*/, async (ctx) => {
  const query = ctx.inlineQuery.query.trim();
  const userId = ctx.from!.id;
  const session = userSessions.get(userId);
  
  if (!session || !session.team) {
    return ctx.answerInlineQuery([{
      type: 'article',
      id: 'no_team',
      title: 'Please select a team first',
      description: 'Use /start to choose BAR or KITCHEN team',
      input_message_content: {
        message_text: 'Please use /start to select your team (BAR or KITCHEN) first!',
      }
    }]);
  }
  
  const teamItems = getItemsByTeam(session.team);
  const fuse = session.team === 'BAR' ? barFuse : kitchenFuse;
  
  if (!query) {
    // Show recent items from user's team
    const sampleResults = teamItems.slice(0, 8).map((item, index) => ({
      type: 'article' as const,
      id: `sample_${index}`,
      title: item.name,
      description: `From ${session.team} team`,
      input_message_content: {
        message_text: item.name,
      }
    }));
    
    return ctx.answerInlineQuery(sampleResults, { cache_time: 300 });
  }
  
  // Team-scoped search
  const searchResults = fuse.search(query);
  const results = searchResults.slice(0, 10).map((result, index) => ({
    type: 'article' as const,
    id: `item_${result.item.id}`,
    title: result.item.name,
    description: `${session.team} team`,
    input_message_content: {
      message_text: result.item.name,
    }
  }));
  
  if (results.length === 0) {
    return ctx.answerInlineQuery([{
      type: 'article',
      id: 'no_results',
      title: 'No items found',
      description: `No ${session.team} items found for "${query}"`,
      input_message_content: {
        message_text: `No items found in ${session.team} team for: "${query}"`,
      }
    }]);
  }
  
  return ctx.answerInlineQuery(results, { cache_time: 300 });
});

// Help Command
bot.command('help', async (ctx) => {
  await ctx.reply(
    '🏪 **KALI Easy Order Help**\n\n' +
    '**Getting Started:**\n' +
    '/start - Choose your team (BAR or KITCHEN)\n\n' +
    '**Navigation:**\n' +
    '📂 Categories - Browse items by category\n' +
    '🔍 Search - Use @botname [term] for inline search\n' +
    '🛒 Cart - View and manage your orders\n' +
    '🔄 Refresh - Update item data\n\n' +
    '**Ordering:**\n' +
    '• Select category → Choose item → Add to cart\n' +
    '• Modify quantities in cart\n' +
    '• Disable items instead of removing them\n\n' +
    'Team channels:\n' +
    '🍴 Kitchen: https://t.me/c/3049165819/5\n' +
    '🍹 Bar: https://t.me/c/3049165819/14',
    { parse_mode: 'Markdown' }
  );
});

// Initialize and Start
async function initialize() {
  console.log('🏪 Starting KALI Easy Order Bot...');
  await fetchSheetData();
  
  // Refresh data every 30 minutes
  setInterval(fetchSheetData, 30 * 60 * 1000);
  
  bot.start();
  console.log('✅ KALI Bot is running with team management and ordering system!');
}

initialize();