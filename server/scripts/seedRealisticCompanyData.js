#!/usr/bin/env node
'use strict';

/**
 * Clear tenant module records and seed a realistic Arivu Systems company dataset.
 *
 *   node scripts/seedRealisticCompanyData.js
 *   node scripts/seedRealisticCompanyData.js --org-slug arivu-systems
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const mongoose = require('mongoose');
const { getMongoUris, connectMasterWithRetry } = require('../lib/mongoConnect');
const dbConnectionManager = require('../utils/databaseConnectionManager');
const { runWithTenantContext } = require('../utils/tenantContext');
const { allocate } = require('../services/moduleNumberingService');
const { syncDealRelationshipInstances } = require('../services/dealRelationshipInstanceSync');
const { syncPeopleOrganizationRelationship } = require('../services/peopleOrganizationRelationshipSync');

const Organization = require('../models/Organization');
const User = require('../models/User');
const People = require('../models/People');
const Deal = require('../models/Deal');
const DealLine = require('../models/DealLine');
const Task = require('../models/Task');
const Event = require('../models/Event');
const Case = require('../models/Case');
const Item = require('../models/Item');
const ItemVariant = require('../models/ItemVariant');
const CatalogCategory = require('../models/CatalogCategory');
const CatalogPriceBook = require('../models/CatalogPriceBook');
const Quote = require('../models/Quote');
const QuoteLine = require('../models/QuoteLine');
const SalesOrder = require('../models/SalesOrder');
const SalesOrderLine = require('../models/SalesOrderLine');
const Invoice = require('../models/Invoice');
const InvoiceLine = require('../models/InvoiceLine');
const Payment = require('../models/Payment');
const PaymentAllocation = require('../models/PaymentAllocation');
const Form = require('../models/Form');
const FormResponse = require('../models/FormResponse');
const Document = require('../models/Document');
const Campaign = require('../models/Campaign');
const MarketingAudience = require('../models/MarketingAudience');
const MarketingSegment = require('../models/MarketingSegment');
const InventoryLocation = require('../models/InventoryLocation');
const ItemInventory = require('../models/ItemInventory');
const InventoryAdjustment = require('../models/InventoryAdjustment');
const InventoryTransfer = require('../models/InventoryTransfer');
const { PurchaseOrder, PurchaseOrderLine } = require('../models/PurchaseOrder');
const ContentDocument = require('../models/ContentDocument');
const RelationshipInstance = require('../models/RelationshipInstance');
const ModuleSequence = require('../models/ModuleSequence');

const PIPELINE = 'sales-pipeline';
const STAGES = [
  { name: 'New', probability: 10 },
  { name: 'Qualification', probability: 20 },
  { name: 'Proposal', probability: 40 },
  { name: 'Negotiation', probability: 70 },
  { name: 'Contract Sent', probability: 85 },
  { name: 'Closed Won', probability: 100 },
  { name: 'Closed Lost', probability: 0 },
];

function parseArgs(argv) {
  const out = { orgSlug: 'arivu-systems' };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--org-slug') out.orgSlug = argv[++i];
  }
  return out;
}

function daysFromNow(n) {
  return new Date(Date.now() + n * 86400000);
}
function daysAgo(n) {
  return new Date(Date.now() - n * 86400000);
}
function hoursFrom(base, h) {
  return new Date(base.getTime() + h * 3600000);
}
function money(n) {
  return Math.round(Number(n) * 100) / 100;
}
function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function nextNumber(organizationId, moduleKey, fallbackPrefix) {
  try {
    const result = await allocate({ organizationId, moduleKey });
    if (result?.recordId) return result.recordId;
  } catch (err) {
    console.warn(`   numbering ${moduleKey}: ${err.message}`);
  }
  return `${fallbackPrefix}-${Date.now().toString(36).toUpperCase()}`;
}

async function connectDb() {
  const { masterUri } = getMongoUris();
  await connectMasterWithRetry(masterUri);
  await dbConnectionManager.initializeMasterConnection();
}

async function resolveTenant(orgSlug) {
  const org = await Organization.findOne({ slug: orgSlug, isTenant: true });
  if (!org) throw new Error(`Tenant not found: ${orgSlug}`);
  return org;
}

async function resolveUsers(organizationId) {
  const users = await User.find({ organizationId, status: 'active' }).select('_id email firstName lastName isOwner').lean();
  const owner = users.find((u) => u.isOwner) || users[0];
  const teammate = users.find((u) => String(u._id) !== String(owner._id)) || owner;
  if (!owner) throw new Error('No active users on tenant');
  return { owner, teammate, users };
}

const TENANT_COLLECTIONS = [
  'peoples', 'deals', 'deallines', 'tasks', 'taskcomments', 'events',
  'quotes', 'quotelines', 'quotesections', 'quoteapprovals', 'quotedocuments', 'quoteconversionlinks',
  'salesorders', 'salesorderlines', 'salesordersections', 'salesorderfulfillments', 'salesorderinvoiceallocations',
  'invoices', 'invoicelines', 'invoicesections', 'invoicedocuments',
  'payments', 'paymentallocations', 'refunds', 'refundallocations',
  'customercreditapplications', 'customercreditbalances',
  'cases', 'items', 'itemvariants', 'catalogcategories', 'catalogpricebooks', 'catalogpricebookentries',
  'forms', 'formresponses', 'documents', 'documentfolders', 'documentauditevents', 'documentrecents',
  'campaigns', 'campaignrecipients', 'marketingaudiences', 'marketingsegments', 'marketing_assets',
  'inventorylocations', 'iteminventories', 'inventoryledgerentries', 'inventorytransactions',
  'inventoryreservations', 'inventorytransfers', 'inventoryadjustments', 'inventorycounts',
  'purchaseorders', 'purchaseorderlines', 'receiptnotes', 'receiptnotelines',
  'deliverynotes', 'deliverynotelines', 'purchasereturns', 'deliveryreturns', 'salesreturns',
  'relationshipinstances', 'recordactivities', 'recorddescriptionversions',
  'trash_snapshots', 'contentdocuments', 'contentdocumentversions',
  'webforms', 'webformsubmissions', 'appointments',
  'auditassignments', 'auditexecutioncontexts', 'audittimelines',
  'slainstances', 'slaexecutionlogs',
];

async function clearModuleData(orgId) {
  const db = mongoose.connection.db;
  const names = new Set(await db.listCollections().toArray().then((rows) => rows.map((r) => r.name)));
  const summary = {};

  for (const name of TENANT_COLLECTIONS) {
    if (!names.has(name)) continue;
    const result = await db.collection(name).deleteMany({ organizationId: orgId });
    if (result.deletedCount) summary[name] = result.deletedCount;
  }

  const accounts = await db.collection('organizations').deleteMany({ isTenant: { $ne: true } });
  if (accounts.deletedCount) summary.crmOrganizations = accounts.deletedCount;

  await ModuleSequence.updateMany({ organizationId: orgId }, { $set: { nextValue: 1 } });
  return summary;
}

async function seedCatalog(orgId, ownerId) {
  const categoryDefs = [
    { name: 'Platform Subscriptions', slug: 'platform-subscriptions' },
    { name: 'Professional Services', slug: 'professional-services' },
    { name: 'Support Plans', slug: 'support-plans' },
    { name: 'Training', slug: 'training' },
    { name: 'Hardware Kits', slug: 'hardware-kits' },
  ];
  const categories = {};
  for (let i = 0; i < categoryDefs.length; i += 1) {
    const def = categoryDefs[i];
    categories[def.slug] = await CatalogCategory.create({
      organizationId: orgId,
      name: def.name,
      slug: def.slug,
      path: `/${def.slug}`,
      sortOrder: i,
      isActive: true,
      createdBy: ownerId,
      modifiedBy: ownerId,
    });
  }

  await CatalogPriceBook.create({
    organizationId: orgId,
    name: 'Standard USD Price Book',
    description: 'List prices for direct customers',
    currency: 'USD',
    isDefault: true,
    isActive: true,
    createdBy: ownerId,
    modifiedBy: ownerId,
  });
  await CatalogPriceBook.create({
    organizationId: orgId,
    name: 'Partner Price Book',
    description: 'Reseller and SI pricing',
    currency: 'USD',
    isDefault: false,
    isActive: true,
    customerTypes: ['Partner'],
    priority: 10,
    createdBy: ownerId,
    modifiedBy: ownerId,
  });

  const itemDefs = [
    { code: 'ARV-SALES-SEAT', name: 'Arivu Sales Seat', type: 'Service', cat: 'platform-subscriptions', price: 79, cost: 12, uom: 'units', life: 'Active', desc: 'Named user license for Sales, billed annually.' },
    { code: 'ARV-HD-SEAT', name: 'Arivu Helpdesk Seat', type: 'Service', cat: 'platform-subscriptions', price: 59, cost: 10, uom: 'units', life: 'Active', desc: 'Named agent license for Helpdesk.' },
    { code: 'ARV-MKT-SEAT', name: 'Arivu Marketing Seat', type: 'Service', cat: 'platform-subscriptions', price: 49, cost: 8, uom: 'units', life: 'Active', desc: 'Marketing user license with campaign send access.' },
    { code: 'ARV-INV-SEAT', name: 'Arivu Inventory Seat', type: 'Service', cat: 'platform-subscriptions', price: 45, cost: 8, uom: 'units', life: 'Active', desc: 'Inventory and warehouse operator license.' },
    { code: 'ARV-IMPL-STD', name: 'Standard Implementation', type: 'Service', cat: 'professional-services', price: 18000, cost: 7200, uom: 'units', life: 'Active', desc: 'Four-week implementation covering core Sales and Helpdesk.' },
    { code: 'ARV-IMPL-ENT', name: 'Enterprise Implementation', type: 'Service', cat: 'professional-services', price: 64000, cost: 24000, uom: 'units', life: 'Active', desc: 'Multi-app rollout with data migration and SSO.' },
    { code: 'ARV-DATA-MIG', name: 'Legacy CRM Data Migration', type: 'Service', cat: 'professional-services', price: 9500, cost: 3800, uom: 'units', life: 'Active', desc: 'Extract, map, and load from Salesforce, HubSpot, or Vtiger.' },
    { code: 'ARV-SUP-PREM', name: 'Premier Support', type: 'Service', cat: 'support-plans', price: 12000, cost: 3600, uom: 'units', life: 'Active', desc: '24x5 named CSM, 1-hour P1 response.' },
    { code: 'ARV-SUP-STD', name: 'Standard Support', type: 'Service', cat: 'support-plans', price: 3600, cost: 900, uom: 'units', life: 'Active', desc: 'Business-hours support with 8-hour P1 response.' },
    { code: 'ARV-TRN-ADMIN', name: 'Admin Certification Workshop', type: 'Service', cat: 'training', price: 2400, cost: 600, uom: 'units', life: 'Active', desc: 'Two-day remote workshop for tenant administrators.' },
    { code: 'ARV-TRN-SALES', name: 'Sales Team Enablement', type: 'Service', cat: 'training', price: 1800, cost: 450, uom: 'units', life: 'Active', desc: 'Half-day pipeline and quoting workshop.' },
    { code: 'ARV-KIT-AUDIT', name: 'Field Audit Tablet Kit', type: 'Product', cat: 'hardware-kits', price: 890, cost: 510, uom: 'pcs', life: 'Active', desc: 'Rugged tablet, barcode sled, and charger for Audit beats.' },
    { code: 'ARV-KIT-SCAN', name: 'Warehouse Scan Gun', type: 'Serialized Product', cat: 'hardware-kits', price: 420, cost: 210, uom: 'pcs', life: 'Active', desc: 'Serialized Bluetooth scanner for Inventory receiving.' },
    { code: 'ARV-PRINT-PACK', name: 'Onboarding Print Pack', type: 'Non-Stock Product', cat: 'hardware-kits', price: 65, cost: 18, uom: 'boxes', life: 'Active', desc: 'Quick-start cards and admin runbooks shipped at go-live.' },
    { code: 'ARV-BUNDLE-GO', name: 'Go-Live Bundle', type: 'Bundle', cat: 'professional-services', price: 24500, cost: 9800, uom: 'units', life: 'Active', desc: 'Standard implementation, admin workshop, and premier support year one.' },
    { code: 'ARV-SALES-SEAT-LEG', name: 'Arivu Sales Seat (Legacy SKU)', type: 'Service', cat: 'platform-subscriptions', price: 69, cost: 12, uom: 'units', life: 'Discontinued', desc: 'Previous seat SKU retained for renewals only.' },
    { code: 'ARV-PILOT-LAB', name: 'Innovation Lab Pilot', type: 'Service', cat: 'professional-services', price: 5000, cost: 2000, uom: 'units', life: 'Draft', desc: 'Unpublished pilot package for design partners.' },
    { code: 'ARV-KIT-RFID', name: 'RFID Dock Door Kit', type: 'Product', cat: 'hardware-kits', price: 2400, cost: 1500, uom: 'pcs', life: 'Archived', desc: 'Retired RFID kit replaced by scan-gun workflow.' },
  ];

  const items = {};
  for (const def of itemDefs) {
    const category = categories[def.cat];
    const item = await Item.create({
      organizationId: orgId,
      item_name: def.name,
      item_code: def.code,
      item_type: def.type,
      category: category.name,
      categoryId: category._id,
      lifecycle_state: def.life,
      status: def.life === 'Active' ? 'Active' : 'Inactive',
      unit_of_measure: def.uom,
      selling_price: def.price,
      cost_price: def.cost,
      currency: 'USD',
      description: def.desc,
      createdBy: ownerId,
      assignedTo: ownerId,
      modifiedBy: ownerId,
    });
    const variant = await ItemVariant.create({
      organizationId: orgId,
      itemId: item._id,
      variant_code: def.code,
      is_default: true,
      lifecycle_state: def.life,
      unit_of_measure: def.uom,
      selling_price: def.price,
      cost_price: def.cost,
      currency: 'USD',
      createdBy: ownerId,
      modifiedBy: ownerId,
    });
    item.defaultVariantId = variant._id;
    await item.save();
    items[def.code] = { item, variant, price: def.price, name: def.name, code: def.code, uom: def.uom };
  }
  return items;
}

async function seedAccounts(ownerId, teammateId) {
  const defs = [
    { key: 'northwind', name: 'Northwind Health Systems', industry: 'Healthcare', types: ['Customer'], customerStatus: 'Active', customerTier: 'Gold', website: 'https://northwindhealth.example', phone: '+1 415 555 0142', address: '400 Mission Street, San Francisco, CA 94105', paymentTerms: 'Net 30', creditLimit: 250000, annualRevenue: 820000000, numberOfEmployees: 4200, assignedTo: ownerId },
    { key: 'helios', name: 'Helios Manufacturing', industry: 'Manufacturing', types: ['Customer'], customerStatus: 'Active', customerTier: 'Gold', website: 'https://heliosmanufacturing.example', phone: '+1 503 555 0198', address: '1800 NW Front Ave, Portland, OR 97209', paymentTerms: 'Net 45', creditLimit: 180000, annualRevenue: 410000000, numberOfEmployees: 2100, assignedTo: ownerId },
    { key: 'cedar', name: 'Cedar & Pine Retail Group', industry: 'Retail', types: ['Customer'], customerStatus: 'Active', customerTier: 'Silver', website: 'https://cedarpine.example', phone: '+1 206 555 0114', address: '88 Pine Street, Seattle, WA 98101', paymentTerms: 'Net 30', creditLimit: 90000, annualRevenue: 165000000, numberOfEmployees: 980, assignedTo: teammateId },
    { key: 'meridian', name: 'Meridian Capital Partners', industry: 'Finance', types: ['Customer'], customerStatus: 'Active', customerTier: 'Gold', website: 'https://meridiancapital.example', phone: '+1 212 555 0177', address: '200 Park Avenue, New York, NY 10166', paymentTerms: 'Net 15', creditLimit: 300000, annualRevenue: 1200000000, numberOfEmployees: 860, assignedTo: ownerId },
    { key: 'atlas', name: 'Atlas Freight Logistics', industry: 'Technology', types: ['Customer'], customerStatus: 'Active', customerTier: 'Silver', website: 'https://atlasfreight.example', phone: '+1 312 555 0133', address: '233 S Wacker Drive, Chicago, IL 60606', paymentTerms: 'Net 30', creditLimit: 120000, annualRevenue: 275000000, numberOfEmployees: 1500, assignedTo: teammateId },
    { key: 'brightpath', name: 'BrightPath Learning', industry: 'Technology', types: ['Customer'], customerStatus: 'Active', customerTier: 'Bronze', website: 'https://brightpathlearning.example', phone: '+1 617 555 0160', address: '1 Broadway, Cambridge, MA 02142', paymentTerms: 'Net 30', creditLimit: 40000, annualRevenue: 28000000, numberOfEmployees: 140, assignedTo: teammateId },
    { key: 'harborview', name: 'Harborview Hospitality', industry: 'Retail', types: ['Customer'], customerStatus: 'Active', customerTier: 'Silver', website: 'https://harborviewhotels.example', phone: '+1 305 555 0188', address: '1500 Ocean Drive, Miami, FL 33139', paymentTerms: 'Net 30', creditLimit: 75000, annualRevenue: 94000000, numberOfEmployees: 620, assignedTo: ownerId },
    { key: 'summit', name: 'Summit Foods Co', industry: 'Manufacturing', types: ['Customer'], customerStatus: 'Active', customerTier: 'Bronze', website: 'https://summitfoods.example', phone: '+1 612 555 0121', address: '700 Nicollet Mall, Minneapolis, MN 55402', paymentTerms: 'Net 45', creditLimit: 55000, annualRevenue: 61000000, numberOfEmployees: 340, assignedTo: teammateId },
    { key: 'lumen', name: 'Lumen Energy', industry: 'Manufacturing', types: ['Customer'], customerStatus: 'Prospect', customerTier: 'Silver', website: 'https://lumenenergy.example', phone: '+1 713 555 0155', address: '1000 Louisiana Street, Houston, TX 77002', paymentTerms: 'Net 30', creditLimit: 0, annualRevenue: 530000000, numberOfEmployees: 1900, assignedTo: ownerId },
    { key: 'oakridge', name: 'Oakridge Clinics', industry: 'Healthcare', types: ['Customer'], customerStatus: 'Lead Customer', customerTier: 'Bronze', website: 'https://oakridgeclinics.example', phone: '+1 704 555 0109', address: '201 S College Street, Charlotte, NC 28244', paymentTerms: 'Net 30', creditLimit: 0, annualRevenue: 18000000, numberOfEmployees: 95, assignedTo: teammateId },
    { key: 'pinnacle', name: 'Pinnacle Insurance', industry: 'Finance', types: ['Customer'], customerStatus: 'Churned', customerTier: 'Silver', website: 'https://pinnacleinsurance.example', phone: '+1 860 555 0144', address: 'One Financial Plaza, Hartford, CT 06103', paymentTerms: 'Net 30', creditLimit: 0, annualRevenue: 390000000, numberOfEmployees: 1700, assignedTo: ownerId },
    { key: 'redwood', name: 'Redwood Analytics', industry: 'Technology', types: ['Customer'], customerStatus: 'Prospect', customerTier: 'Bronze', website: 'https://redwoodanalytics.example', phone: '+1 650 555 0190', address: '3000 Sand Hill Road, Menlo Park, CA 94025', paymentTerms: 'Net 30', creditLimit: 0, annualRevenue: 12000000, numberOfEmployees: 70, assignedTo: teammateId },
    { key: 'nimbus', name: 'Nimbus Consulting', industry: 'Technology', types: ['Partner'], partnerStatus: 'Active', partnerTier: 'Platinum', partnerType: 'System Integrator', website: 'https://nimbusconsulting.example', phone: '+1 512 555 0118', address: '500 W 2nd Street, Austin, TX 78701', assignedTo: ownerId },
    { key: 'bluepeak', name: 'BluePeak Channel Partners', industry: 'Technology', types: ['Partner'], partnerStatus: 'Onboarding', partnerTier: 'Gold', partnerType: 'Reseller', website: 'https://bluepeakchannel.example', phone: '+1 303 555 0166', address: '1700 Lincoln Street, Denver, CO 80203', assignedTo: teammateId },
    { key: 'cloudspan', name: 'Cloudspan Hosting', industry: 'Technology', types: ['Vendor'], vendorStatus: 'Approved', website: 'https://cloudspan.example', phone: '+1 408 555 0137', address: '50 W San Fernando Street, San Jose, CA 95113', assignedTo: ownerId },
    { key: 'parceline', name: 'Parceline Logistics', industry: 'Technology', types: ['Vendor'], vendorStatus: 'Pending', website: 'https://parceline.example', phone: '+1 901 555 0128', address: '50 N Front Street, Memphis, TN 38103', assignedTo: teammateId },
    { key: 'apex', name: 'Apex Distribution', industry: 'Retail', types: ['Distributor'], website: 'https://apexdistribution.example', phone: '+1 214 555 0172', address: '2100 Ross Avenue, Dallas, TX 75201', assignedTo: ownerId },
    { key: 'metro', name: 'Metro Office Dealers', industry: 'Retail', types: ['Dealer'], dealerLevel: 'Authorized', website: 'https://metroofficedealers.example', phone: '+1 404 555 0151', address: '191 Peachtree Street, Atlanta, GA 30303', assignedTo: teammateId },
  ];

  const accounts = {};
  for (const def of defs) {
    const role = def.types[0];
    const doc = await Organization.create({
      name: def.name,
      industry: def.industry,
      isTenant: false,
      types: def.types,
      participations: { SALES: { role } },
      website: def.website,
      phone: def.phone,
      address: def.address,
      customerStatus: def.customerStatus,
      customerTier: def.customerTier,
      partnerStatus: def.partnerStatus,
      partnerTier: def.partnerTier,
      partnerType: def.partnerType,
      vendorStatus: def.vendorStatus,
      dealerLevel: def.dealerLevel,
      paymentTerms: def.paymentTerms,
      creditLimit: def.creditLimit,
      annualRevenue: def.annualRevenue,
      numberOfEmployees: def.numberOfEmployees,
      createdBy: def.assignedTo,
      assignedTo: def.assignedTo,
      accountManager: def.assignedTo,
      source: 'Direct',
      tags: [role],
    });
    accounts[def.key] = doc;
  }
  return accounts;
}

async function seedPeople(orgId, ownerId, teammateId, accounts) {
  const defs = [
    { first: 'Amelia', last: 'Hart', email: 'amelia.hart@northwindhealth.example', phone: '+1 415 555 1101', account: 'northwind', role: 'Contact', contact: 'Active', title: 'VP Revenue Operations', assignedTo: ownerId },
    { first: 'Noah', last: 'Patel', email: 'noah.patel@northwindhealth.example', phone: '+1 415 555 1102', account: 'northwind', role: 'Contact', contact: 'Active', title: 'Director of IT', assignedTo: ownerId },
    { first: 'Sofia', last: 'Ramirez', email: 'sofia.ramirez@heliosmanufacturing.example', phone: '+1 503 555 1201', account: 'helios', role: 'Contact', contact: 'Active', title: 'COO', assignedTo: ownerId },
    { first: 'Jonah', last: 'Blake', email: 'jonah.blake@heliosmanufacturing.example', phone: '+1 503 555 1202', account: 'helios', role: 'Contact', contact: 'Active', title: 'Plant Systems Manager', assignedTo: ownerId },
    { first: 'Priya', last: 'Shah', email: 'priya.shah@cedarpine.example', phone: '+1 206 555 1301', account: 'cedar', role: 'Contact', contact: 'Active', title: 'Head of Retail Ops', assignedTo: teammateId },
    { first: 'Marcus', last: 'Cole', email: 'marcus.cole@cedarpine.example', phone: '+1 206 555 1302', account: 'cedar', role: 'Contact', contact: 'Inactive', title: 'Former CRM Admin', assignedTo: teammateId },
    { first: 'Elena', last: 'Vasquez', email: 'elena.vasquez@meridiancapital.example', phone: '+1 212 555 1401', account: 'meridian', role: 'Contact', contact: 'Active', title: 'Chief Operating Officer', assignedTo: ownerId },
    { first: 'David', last: 'Cho', email: 'david.cho@meridiancapital.example', phone: '+1 212 555 1402', account: 'meridian', role: 'Contact', contact: 'Active', title: 'Head of Procurement', assignedTo: ownerId },
    { first: 'Hannah', last: 'Brooks', email: 'hannah.brooks@atlasfreight.example', phone: '+1 312 555 1501', account: 'atlas', role: 'Contact', contact: 'Active', title: 'VP Customer Experience', assignedTo: teammateId },
    { first: 'Owen', last: 'Grant', email: 'owen.grant@brightpathlearning.example', phone: '+1 617 555 1601', account: 'brightpath', role: 'Contact', contact: 'Active', title: 'Founder', assignedTo: teammateId },
    { first: 'Lucia', last: 'Fernandez', email: 'lucia.fernandez@harborviewhotels.example', phone: '+1 305 555 1701', account: 'harborview', role: 'Contact', contact: 'Active', title: 'Director of Guest Systems', assignedTo: ownerId },
    { first: 'Caleb', last: 'Nguyen', email: 'caleb.nguyen@summitfoods.example', phone: '+1 612 555 1801', account: 'summit', role: 'Contact', contact: 'Active', title: 'IT Manager', assignedTo: teammateId },
    { first: 'Rita', last: 'Menon', email: 'rita.menon@lumenenergy.example', phone: '+1 713 555 1901', account: 'lumen', role: 'Lead', lead: 'Qualified', title: 'VP Digital', assignedTo: ownerId },
    { first: 'Evan', last: 'Walsh', email: 'evan.walsh@lumenenergy.example', phone: '+1 713 555 1902', account: 'lumen', role: 'Lead', lead: 'Contacted', title: 'Enterprise Architect', assignedTo: ownerId },
    { first: 'Maya', last: 'Ibrahim', email: 'maya.ibrahim@oakridgeclinics.example', phone: '+1 704 555 2001', account: 'oakridge', role: 'Lead', lead: 'New', title: 'Practice Administrator', assignedTo: teammateId },
    { first: 'Chris', last: 'Dalton', email: 'chris.dalton@pinnacleinsurance.example', phone: '+1 860 555 2101', account: 'pinnacle', role: 'Contact', contact: 'DoNotContact', title: 'Former Sponsor', assignedTo: ownerId, dnc: true },
    { first: 'Leah', last: 'Kim', email: 'leah.kim@redwoodanalytics.example', phone: '+1 650 555 2201', account: 'redwood', role: 'Lead', lead: 'Nurturing', title: 'Head of Sales', assignedTo: teammateId },
    { first: 'Victor', last: 'Singh', email: 'victor.singh@redwoodanalytics.example', phone: '+1 650 555 2202', account: 'redwood', role: 'Lead', lead: 'Re-Engage', title: 'CEO', assignedTo: teammateId },
    { first: 'Paula', last: 'Jensen', email: 'paula.jensen@inbound.example', phone: '+1 646 555 2301', account: null, role: 'Lead', lead: 'Disqualified', title: 'Student researcher', assignedTo: teammateId },
    { first: 'Andre', last: 'Williams', email: 'andre.williams@nimbusconsulting.example', phone: '+1 512 555 2401', account: 'nimbus', role: 'Contact', contact: 'Active', title: 'Alliance Director', assignedTo: ownerId },
    { first: 'Nina', last: 'Kowalski', email: 'nina.kowalski@bluepeakchannel.example', phone: '+1 303 555 2501', account: 'bluepeak', role: 'Contact', contact: 'Active', title: 'Partner Manager', assignedTo: teammateId },
    { first: 'Greg', last: 'Hollis', email: 'greg.hollis@cloudspan.example', phone: '+1 408 555 2601', account: 'cloudspan', role: 'Contact', contact: 'Active', title: 'Account Executive', assignedTo: ownerId },
    { first: 'Tara', last: 'Bennett', email: 'tara.bennett@parceline.example', phone: '+1 901 555 2701', account: 'parceline', role: 'Contact', contact: 'Active', title: 'Vendor Manager', assignedTo: teammateId },
    { first: 'Samir', last: 'Qureshi', email: 'samir.qureshi@apexdistribution.example', phone: '+1 214 555 2801', account: 'apex', role: 'Contact', contact: 'Active', title: 'Channel Lead', assignedTo: ownerId },
    { first: 'Holly', last: 'Fraser', email: 'holly.fraser@metroofficedealers.example', phone: '+1 404 555 2901', account: 'metro', role: 'Contact', contact: 'Active', title: 'Dealer Principal', assignedTo: teammateId },
    { first: 'Isabel', last: 'Morales', email: 'isabel.morales@northwindhealth.example', phone: '+1 415 555 1103', account: 'northwind', role: 'Contact', contact: 'Active', title: 'Helpdesk Manager', assignedTo: ownerId },
    { first: 'Ben', last: 'Carter', email: 'ben.carter@heliosmanufacturing.example', phone: '+1 503 555 1203', account: 'helios', role: 'Contact', contact: 'Active', title: 'Procurement Lead', assignedTo: ownerId },
    { first: 'Keisha', last: 'Adams', email: 'keisha.adams@webinar.example', phone: '+1 404 555 3001', account: null, role: 'Lead', lead: 'Contacted', title: 'Operations Director', assignedTo: ownerId },
  ];

  const people = [];
  for (const def of defs) {
    const account = def.account ? accounts[def.account] : null;
    const sales = def.role === 'Lead'
      ? { role: 'Lead', lead_status: def.lead }
      : { role: 'Contact', contact_status: def.contact };
    const person = await People.create({
      organizationId: orgId,
      createdBy: def.assignedTo,
      assignedTo: def.assignedTo,
      first_name: def.first,
      last_name: def.last,
      email: def.email,
      phone: def.phone,
      mobile: def.phone,
      organization: account?._id || null,
      source: def.role === 'Lead' ? 'Web Form' : 'Direct',
      tags: [def.role, def.title],
      do_not_contact: Boolean(def.dnc),
      participations: {
        SALES: sales,
        HELPDESK: def.role === 'Contact' ? { role: 'Customer' } : undefined,
      },
    });
    if (account) {
      await syncPeopleOrganizationRelationship({
        tenantOrganizationId: orgId,
        personId: person._id,
        organizationValue: account._id,
        userId: def.assignedTo,
      });
    }
    people.push({ ...def, doc: person, account });
  }

  for (const [key, account] of Object.entries(accounts)) {
    const primary = people.find((p) => p.account && p.account._id.equals(account._id));
    if (primary) {
      account.primaryContact = primary.doc._id;
      await account.save();
    }
  }
  return people;
}

function personByEmail(people, email) {
  return people.find((p) => p.email === email);
}

async function addDealLines(orgId, deal, lines, catalog) {
  let total = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const cat = catalog[line.code];
    const qty = line.qty;
    const unit = line.price != null ? line.price : cat.price;
    const subtotal = money(qty * unit);
    total += subtotal;
    await DealLine.create({
      organizationId: orgId,
      dealId: deal._id,
      itemId: cat.item._id,
      variantId: cat.variant._id,
      quantity: qty,
      skuSnapshot: cat.code,
      nameSnapshot: cat.name,
      unitOfMeasureSnapshot: cat.uom,
      expectedUnitPrice: unit,
      listPriceSnapshot: cat.price,
      lineSubtotal: subtotal,
      lineTotal: subtotal,
      lineOrder: i + 1,
    });
  }
  deal.amount = money(total);
  deal.amountMode = 'AUTO';
  deal.linesGrandTotal = money(total);
  await deal.save();
}

async function seedDeals(orgId, ownerId, teammateId, accounts, people, catalog) {
  const defs = [
    { name: 'Northwind — Enterprise platform rollout', account: 'northwind', email: 'amelia.hart@northwindhealth.example', stage: 'Closed Won', amountHint: 186400, type: 'New Business', assignedTo: ownerId, close: daysAgo(42), next: 'Kick off implementation', lines: [{ code: 'ARV-SALES-SEAT', qty: 120 }, { code: 'ARV-HD-SEAT', qty: 40 }, { code: 'ARV-IMPL-ENT', qty: 1 }, { code: 'ARV-SUP-PREM', qty: 1 }] },
    { name: 'Helios — Plant operations CRM', account: 'helios', email: 'sofia.ramirez@heliosmanufacturing.example', stage: 'Closed Won', amountHint: 92400, type: 'New Business', assignedTo: ownerId, close: daysAgo(18), next: 'Schedule hypercare review', lines: [{ code: 'ARV-SALES-SEAT', qty: 60 }, { code: 'ARV-INV-SEAT', qty: 25 }, { code: 'ARV-IMPL-STD', qty: 1 }, { code: 'ARV-KIT-SCAN', qty: 12 }] },
    { name: 'Cedar & Pine — Store ops expansion', account: 'cedar', email: 'priya.shah@cedarpine.example', stage: 'Contract Sent', amountHint: 47800, type: 'Existing Business', assignedTo: teammateId, close: daysFromNow(12), next: 'Legal redlines due Friday', lines: [{ code: 'ARV-SALES-SEAT', qty: 35 }, { code: 'ARV-MKT-SEAT', qty: 8 }, { code: 'ARV-TRN-SALES', qty: 2 }] },
    { name: 'Meridian — Wealth desk helpdesk', account: 'meridian', email: 'elena.vasquez@meridiancapital.example', stage: 'Negotiation', amountHint: 81200, type: 'New Business', assignedTo: ownerId, close: daysFromNow(21), next: 'Procurement security questionnaire', lines: [{ code: 'ARV-HD-SEAT', qty: 80 }, { code: 'ARV-IMPL-STD', qty: 1 }, { code: 'ARV-SUP-PREM', qty: 1 }] },
    { name: 'Atlas Freight — Control tower', account: 'atlas', email: 'hannah.brooks@atlasfreight.example', stage: 'Proposal', amountHint: 56300, type: 'New Business', assignedTo: teammateId, close: daysFromNow(35), next: 'Walk through quote QT with CX team', lines: [{ code: 'ARV-SALES-SEAT', qty: 45 }, { code: 'ARV-HD-SEAT', qty: 20 }, { code: 'ARV-DATA-MIG', qty: 1 }] },
    { name: 'Harborview — Guest recovery desk', account: 'harborview', email: 'lucia.fernandez@harborviewhotels.example', stage: 'Qualification', amountHint: 28600, type: 'New Business', assignedTo: ownerId, close: daysFromNow(48), next: 'Confirm property count and seat estimate', lines: [{ code: 'ARV-HD-SEAT', qty: 30 }, { code: 'ARV-IMPL-STD', qty: 1 }] },
    { name: 'Lumen Energy — Field sales + audit', account: 'lumen', email: 'rita.menon@lumenenergy.example', stage: 'New', amountHint: 71000, type: 'New Business', assignedTo: ownerId, close: daysFromNow(75), next: 'Discovery workshop with VP Digital', lines: [{ code: 'ARV-SALES-SEAT', qty: 50 }, { code: 'ARV-KIT-AUDIT', qty: 18 }] },
    { name: 'Oakridge Clinics — Starter package', account: 'oakridge', email: 'maya.ibrahim@oakridgeclinics.example', stage: 'Qualification', amountHint: 16400, type: 'New Business', assignedTo: teammateId, close: daysFromNow(40), next: 'Send clinic workflow questionnaire', lines: [{ code: 'ARV-SALES-SEAT', qty: 12 }, { code: 'ARV-HD-SEAT', qty: 6 }, { code: 'ARV-TRN-ADMIN', qty: 1 }] },
    { name: 'BrightPath — Renewal FY27', account: 'brightpath', email: 'owen.grant@brightpathlearning.example', stage: 'Negotiation', amountHint: 19200, type: 'Existing Business', assignedTo: teammateId, close: daysFromNow(9), next: 'Confirm seat true-up', lines: [{ code: 'ARV-SALES-SEAT', qty: 18 }, { code: 'ARV-SUP-STD', qty: 1 }] },
    { name: 'Summit Foods — Inventory go-live', account: 'summit', email: 'caleb.nguyen@summitfoods.example', stage: 'Proposal', amountHint: 33750, type: 'New Business', assignedTo: teammateId, close: daysFromNow(28), next: 'Warehouse walkthrough', lines: [{ code: 'ARV-INV-SEAT', qty: 15 }, { code: 'ARV-KIT-SCAN', qty: 8 }, { code: 'ARV-IMPL-STD', qty: 1 }] },
    { name: 'Redwood Analytics — Competitive replace', account: 'redwood', email: 'leah.kim@redwoodanalytics.example', stage: 'New', amountHint: 22100, type: 'New Business', assignedTo: teammateId, close: daysFromNow(90), next: 'Re-engage CEO after budget cycle', lines: [{ code: 'ARV-SALES-SEAT', qty: 20 }, { code: 'ARV-DATA-MIG', qty: 1 }] },
    { name: 'Pinnacle Insurance — Platform exit', account: 'pinnacle', email: 'chris.dalton@pinnacleinsurance.example', stage: 'Closed Lost', amountHint: 54000, type: 'Existing Business', assignedTo: ownerId, close: daysAgo(60), next: '', lostReason: 'Chose incumbent renewal after budget freeze', lines: [{ code: 'ARV-SALES-SEAT', qty: 70 }, { code: 'ARV-HD-SEAT', qty: 25 }] },
    { name: 'Nimbus — SI co-sell Northwind phase 2', account: 'nimbus', email: 'andre.williams@nimbusconsulting.example', stage: 'Proposal', amountHint: 41000, type: 'New Business', assignedTo: ownerId, close: daysFromNow(30), next: 'Joint proposal with Nimbus delivery lead', lines: [{ code: 'ARV-IMPL-ENT', qty: 1 }, { code: 'ARV-TRN-ADMIN', qty: 2 }] },
    { name: 'Meridian — Marketing cloud add-on', account: 'meridian', email: 'david.cho@meridiancapital.example', stage: 'Closed Won', amountHint: 14800, type: 'Existing Business', assignedTo: ownerId, close: daysAgo(7), next: 'Provision marketing seats', lines: [{ code: 'ARV-MKT-SEAT', qty: 20 }, { code: 'ARV-TRN-SALES', qty: 1 }] },
    { name: 'Helios — Premier support renewal', account: 'helios', email: 'ben.carter@heliosmanufacturing.example', stage: 'Contract Sent', amountHint: 12000, type: 'Existing Business', assignedTo: ownerId, close: daysFromNow(6), next: 'Await signed renewal', lines: [{ code: 'ARV-SUP-PREM', qty: 1 }] },
    { name: 'Cedar & Pine — Lost to in-house build', account: 'cedar', email: 'priya.shah@cedarpine.example', stage: 'Closed Lost', amountHint: 18000, type: 'New Business', assignedTo: teammateId, close: daysAgo(25), next: '', lostReason: 'Internal IT committed to custom portal', lines: [{ code: 'ARV-MKT-SEAT', qty: 10 }, { code: 'ARV-IMPL-STD', qty: 1 }] },
  ];

  const deals = [];
  for (const def of defs) {
    const account = accounts[def.account];
    const person = personByEmail(people, def.email);
    const stageMeta = STAGES.find((s) => s.name === def.stage);
    const status = def.stage === 'Closed Won' ? 'Won' : def.stage === 'Closed Lost' ? 'Lost' : 'Open';
    const deal = await Deal.create({
      organizationId: orgId,
      name: def.name,
      amount: def.amountHint,
      amountMode: 'AUTO',
      currency: 'USD',
      pipeline: PIPELINE,
      stage: def.stage,
      probability: stageMeta.probability,
      expectedCloseDate: def.close,
      actualCloseDate: status === 'Open' ? null : def.close,
      contactId: person?.doc._id,
      accountId: account.types.includes('Customer') ? account._id : null,
      dealPeople: person ? [{ personId: person.doc._id, role: 'decision_maker', isPrimary: true, isActive: true, addedAt: daysAgo(20), addedBy: def.assignedTo }] : [],
      dealOrganizations: account.types.includes('Customer') ? [{ organizationId: account._id, role: 'customer', isPrimary: true }] : [],
      assignedTo: def.assignedTo,
      createdBy: def.assignedTo,
      modifiedBy: def.assignedTo,
      type: def.type,
      source: 'Direct',
      nextStep: def.next,
      status,
      lostReason: def.lostReason || null,
      priority: def.stage === 'Negotiation' || def.stage === 'Contract Sent' ? 'High' : 'Medium',
      description: `${def.name}. Commercial conversation owned by Arivu Systems.`,
      tags: [def.type, def.stage],
    });
    await addDealLines(orgId, deal, def.lines, catalog);
    try {
      await syncDealRelationshipInstances({
        organizationId: orgId,
        dealDoc: deal,
        createdBy: def.assignedTo,
        peopleMode: 'replace',
        organizationsMode: 'replace',
      });
    } catch (err) {
      console.warn(`   deal relationship sync skipped: ${err.message}`);
    }
    deals.push({ ...def, doc: deal, account, person });
  }
  return deals;
}

async function addCommercialLines(Model, orgId, parentField, parentId, lines, catalog) {
  let subtotal = 0;
  const created = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const cat = catalog[line.code];
    const qty = line.qty;
    const unit = line.price != null ? line.price : cat.price;
    const lineTotal = money(qty * unit);
    subtotal += lineTotal;
    const payload = {
      organizationId: orgId,
      [parentField]: parentId,
      variantId: cat.variant._id,
      quantity: qty,
      unitOfMeasure: cat.uom,
      unitPriceSnapshot: unit,
      listPriceSnapshot: cat.price,
      lineSubtotal: lineTotal,
      lineTotal,
      skuSnapshot: cat.code,
      itemNameSnapshot: cat.name,
      lineOrder: i + 1,
    };
    created.push(await Model.create(payload));
  }
  return { lines: created, subtotal: money(subtotal) };
}

async function seedCommercial(orgId, ownerId, teammateId, accounts, people, deals, catalog) {
  const quotes = [];
  const quoteDefs = [
    { title: 'Northwind enterprise rollout', status: 'Converted', deal: 'Northwind — Enterprise platform rollout', assignedTo: ownerId, valid: daysAgo(50) },
    { title: 'Helios plant operations', status: 'Converted', deal: 'Helios — Plant operations CRM', assignedTo: ownerId, valid: daysAgo(25) },
    { title: 'Meridian marketing add-on', status: 'Converted', deal: 'Meridian — Marketing cloud add-on', assignedTo: ownerId, valid: daysAgo(10) },
    { title: 'Cedar store ops expansion', status: 'Sent', deal: 'Cedar & Pine — Store ops expansion', assignedTo: teammateId, valid: daysFromNow(18) },
    { title: 'Meridian wealth desk helpdesk', status: 'Viewed', deal: 'Meridian — Wealth desk helpdesk', assignedTo: ownerId, valid: daysFromNow(14) },
    { title: 'Atlas control tower proposal', status: 'Draft', deal: 'Atlas Freight — Control tower', assignedTo: teammateId, valid: daysFromNow(30) },
    { title: 'Harborview guest recovery', status: 'Pending Approval', deal: 'Harborview — Guest recovery desk', assignedTo: ownerId, valid: daysFromNow(21) },
    { title: 'BrightPath FY27 renewal', status: 'Approved', deal: 'BrightPath — Renewal FY27', assignedTo: teammateId, valid: daysFromNow(10) },
    { title: 'Summit inventory go-live', status: 'Accepted', deal: 'Summit Foods — Inventory go-live', assignedTo: teammateId, valid: daysFromNow(20) },
    { title: 'Helios support renewal', status: 'Partially Accepted', deal: 'Helios — Premier support renewal', assignedTo: ownerId, valid: daysFromNow(8) },
    { title: 'Nimbus co-sell package', status: 'Partially Converted', deal: 'Nimbus — SI co-sell Northwind phase 2', assignedTo: ownerId, valid: daysFromNow(16) },
    { title: 'Oakridge starter package', status: 'Rejected', deal: 'Oakridge Clinics — Starter package', assignedTo: teammateId, valid: daysAgo(3) },
    { title: 'Lumen discovery quote', status: 'Expired', deal: 'Lumen Energy — Field sales + audit', assignedTo: ownerId, valid: daysAgo(5) },
    { title: 'Redwood competitive replace', status: 'Cancelled', deal: 'Redwood Analytics — Competitive replace', assignedTo: teammateId, valid: daysFromNow(12) },
  ];

  for (const def of quoteDefs) {
    const deal = deals.find((d) => d.name === def.deal);
    const lines = deal.lines;
    const quote = await Quote.create({
      organizationId: orgId,
      quoteTitle: def.title,
      status: def.status,
      assignedTo: def.assignedTo,
      contactId: deal.person?.doc._id,
      organizationRefId: deal.account._id,
      dealId: deal.doc._id,
      currency: 'USD',
      quoteDate: daysAgo(12),
      validUntil: def.valid,
      sentToCustomer: ['Sent', 'Viewed', 'Accepted', 'Partially Accepted', 'Partially Converted', 'Converted', 'Rejected'].includes(def.status),
      converted: ['Converted', 'Partially Converted'].includes(def.status),
      conversionStatus: def.status === 'Converted' ? 'Converted' : def.status === 'Partially Converted' ? 'Partially Converted' : 'Not Converted',
      approvalStatus: def.status === 'Pending Approval' ? 'Pending' : def.status === 'Approved' ? 'Approved' : 'Not Required',
    });
    const added = await addCommercialLines(QuoteLine, orgId, 'quoteId', quote._id, lines, catalog);
    quote.subtotal = added.subtotal;
    quote.grandTotal = added.subtotal;
    await quote.save();
    quotes.push({ ...def, doc: quote, deal, lines });
  }

  const salesOrders = [];
  const soDefs = [
    { title: 'Northwind go-live order', status: 'Closed', fulfillmentStatus: 'Fulfilled', quote: 'Northwind enterprise rollout', assignedTo: ownerId },
    { title: 'Helios plant order', status: 'Fulfilled', fulfillmentStatus: 'Fulfilled', quote: 'Helios plant operations', assignedTo: ownerId },
    { title: 'Meridian marketing seats', status: 'In Fulfillment', fulfillmentStatus: 'In Progress', quote: 'Meridian marketing add-on', assignedTo: ownerId },
    { title: 'Summit warehouse rollout', status: 'Confirmed', fulfillmentStatus: 'Not Started', quote: 'Summit inventory go-live', assignedTo: teammateId },
    { title: 'Nimbus phase 2 services', status: 'Partially Fulfilled', fulfillmentStatus: 'Partially Fulfilled', quote: 'Nimbus co-sell package', assignedTo: ownerId },
    { title: 'BrightPath renewal draft', status: 'Draft', fulfillmentStatus: 'Not Started', quote: 'BrightPath FY27 renewal', assignedTo: teammateId },
    { title: 'Cedar expansion hold', status: 'On Hold', fulfillmentStatus: 'Not Started', quote: 'Cedar store ops expansion', assignedTo: teammateId },
    { title: 'Oakridge cancelled order', status: 'Cancelled', fulfillmentStatus: 'Not Started', quote: 'Oakridge starter package', assignedTo: teammateId },
  ];

  for (const def of soDefs) {
    const quote = quotes.find((q) => q.title === def.quote);
    const so = await SalesOrder.create({
      organizationId: orgId,
      orderTitle: def.title,
      status: def.status,
      fulfillmentStatus: def.fulfillmentStatus,
      assignedTo: def.assignedTo,
      contactId: quote.deal.person?.doc._id,
      organizationRefId: quote.deal.account._id,
      dealId: quote.deal.doc._id,
      sourceQuoteId: quote.doc._id,
      sourceType: 'quote',
      currency: 'USD',
      orderDate: daysAgo(8),
      requestedDeliveryDate: daysFromNow(14),
    });
    const added = await addCommercialLines(SalesOrderLine, orgId, 'salesOrderId', so._id, quote.lines, catalog);
    so.subtotal = added.subtotal;
    so.grandTotal = added.subtotal;
    await so.save();
    salesOrders.push({ ...def, doc: so, quote, lines: added.lines });
  }

  const invoices = [];
  const invoiceDefs = [
    { title: 'Northwind annual subscription', status: 'Paid', so: 'Northwind go-live order', assignedTo: ownerId, paidRatio: 1, due: daysAgo(20) },
    { title: 'Helios implementation invoice', status: 'Partially Paid', so: 'Helios plant order', assignedTo: ownerId, paidRatio: 0.5, due: daysFromNow(10) },
    { title: 'Meridian marketing invoice', status: 'Posted', so: 'Meridian marketing seats', assignedTo: ownerId, paidRatio: 0, due: daysFromNow(20) },
    { title: 'Nimbus services invoice', status: 'Approved', so: 'Nimbus phase 2 services', assignedTo: ownerId, paidRatio: 0, due: daysFromNow(25) },
    { title: 'Summit draft invoice', status: 'Draft', so: 'Summit warehouse rollout', assignedTo: teammateId, paidRatio: 0, due: daysFromNow(30) },
    { title: 'BrightPath pending invoice', status: 'Pending Approval', so: 'BrightPath renewal draft', assignedTo: teammateId, paidRatio: 0, due: daysFromNow(18) },
    { title: 'Pinnacle final invoice', status: 'Written Off', so: null, assignedTo: ownerId, paidRatio: 0, due: daysAgo(40), account: 'pinnacle', email: 'chris.dalton@pinnacleinsurance.example', lines: [{ code: 'ARV-SUP-STD', qty: 1 }] },
    { title: 'Cedar cancelled invoice', status: 'Void', so: 'Cedar expansion hold', assignedTo: teammateId, paidRatio: 0, due: daysAgo(2) },
  ];

  for (const def of invoiceDefs) {
    const so = def.so ? salesOrders.find((s) => s.title === def.so) : null;
    const account = so ? so.quote.deal.account : accounts[def.account];
    const person = so ? so.quote.deal.person : personByEmail(people, def.email);
    const lines = so ? so.quote.lines : def.lines;
    const invoice = await Invoice.create({
      organizationId: orgId,
      invoiceTitle: def.title,
      status: def.status,
      assignedTo: def.assignedTo,
      contactId: person?.doc._id,
      organizationRefId: account._id,
      dealId: so?.quote.deal.doc._id || null,
      currency: 'USD',
      invoiceDate: daysAgo(15),
      dueDate: def.due,
      postedAt: ['Posted', 'Partially Paid', 'Paid', 'Written Off'].includes(def.status) ? daysAgo(14) : null,
      sourceType: so ? 'sales_order' : 'manual',
      sourceSalesOrderIds: so ? [so.doc._id] : [],
      paymentTermsSnapshot: account.paymentTerms || 'Net 30',
    });
    const added = await addCommercialLines(InvoiceLine, orgId, 'invoiceId', invoice._id, lines, catalog);
    invoice.subtotal = added.subtotal;
    invoice.grandTotal = added.subtotal;
    invoice.amountPaid = money(added.subtotal * def.paidRatio);
    invoice.amountDue = money(added.subtotal - invoice.amountPaid);
    if (def.status === 'Written Off') invoice.writeOffTotal = added.subtotal;
    await invoice.save();
    invoices.push({ ...def, doc: invoice, account, person, total: added.subtotal });
  }

  const payments = [];
  const paidInv = invoices.find((i) => i.status === 'Paid');
  const partialInv = invoices.find((i) => i.status === 'Partially Paid');
  const postedInv = invoices.find((i) => i.status === 'Posted');

  const paymentDefs = [
    { invoice: paidInv, amount: paidInv.total, status: 'fully_allocated', allocated: paidInv.total, method: 'bank_transfer', ref: 'UTR-NW-88421', purpose: 'invoice_payment' },
    { invoice: partialInv, amount: money(partialInv.total * 0.5), status: 'fully_allocated', allocated: money(partialInv.total * 0.5), method: 'card', ref: 'ch_helios_4412', purpose: 'invoice_payment' },
    { invoice: postedInv, amount: 2500, status: 'recorded', allocated: 0, method: 'check', ref: 'CHK-10091', purpose: 'deposit' },
    { invoice: postedInv, amount: 4000, status: 'partially_allocated', allocated: 1500, method: 'bank_transfer', ref: 'UTR-MD-22019', purpose: 'on_account' },
    { invoice: paidInv, amount: 1200, status: 'partially_refunded', allocated: 1200, refunded: 400, method: 'card', ref: 'ch_nw_refund', purpose: 'invoice_payment' },
    { invoice: paidInv, amount: 800, status: 'fully_refunded', allocated: 0, refunded: 800, method: 'card', ref: 'ch_nw_fullref', purpose: 'invoice_payment' },
    { invoice: partialInv, amount: 950, status: 'reversed', allocated: 0, method: 'bank_transfer', ref: 'UTR-NSF-19', purpose: 'invoice_payment' },
  ];

  for (const def of paymentDefs) {
    const payment = await Payment.create({
      organizationId: orgId,
      organizationRefId: def.invoice.account._id,
      contactId: def.invoice.person?.doc._id,
      amount: def.amount,
      paymentCurrency: 'USD',
      paymentDate: daysAgo(6),
      paymentPurpose: def.purpose,
      paymentInstrumentSnapshot: { method: def.method, referenceNumber: def.ref, provider: 'manual' },
      amountAllocated: def.allocated,
      amountUnallocated: money(def.amount - def.allocated - (def.refunded || 0)),
      amountRefunded: def.refunded || 0,
      status: def.status,
      recordedAt: daysAgo(6),
      recordedBy: ownerId,
      createdBy: ownerId,
      notes: `${def.invoice.title} collection`,
    });
    if (def.allocated > 0) {
      await PaymentAllocation.create({
        organizationId: orgId,
        paymentId: payment.paymentId,
        paymentMongoId: payment._id,
        invoiceId: def.invoice.doc.invoiceId,
        invoiceMongoId: def.invoice.doc._id,
        amountApplied: def.allocated,
        appliedBy: ownerId,
      });
    }
    payments.push(payment);
  }

  return { quotes, salesOrders, invoices, payments };
}

async function seedTasks(orgId, ownerId, teammateId, deals, people) {
  const defs = [
    { title: 'Send Meridian security questionnaire responses', status: 'in_progress', priority: 'high', due: daysFromNow(1), assignedTo: ownerId, deal: 'Meridian — Wealth desk helpdesk' },
    { title: 'Follow up on Cedar contract redlines', status: 'todo', priority: 'high', due: daysFromNow(2), assignedTo: teammateId, deal: 'Cedar & Pine — Store ops expansion' },
    { title: 'Prepare Atlas proposal walkthrough deck', status: 'todo', priority: 'medium', due: daysFromNow(4), assignedTo: teammateId, deal: 'Atlas Freight — Control tower' },
    { title: 'Book Lumen discovery workshop', status: 'todo', priority: 'medium', due: daysFromNow(3), assignedTo: ownerId, deal: 'Lumen Energy — Field sales + audit' },
    { title: 'Confirm BrightPath seat true-up', status: 'in_progress', priority: 'high', due: daysAgo(1), assignedTo: teammateId, deal: 'BrightPath — Renewal FY27' },
    { title: 'Northwind hypercare week-6 review', status: 'completed', priority: 'medium', due: daysAgo(8), assignedTo: ownerId, deal: 'Northwind — Enterprise platform rollout', done: true },
    { title: 'Helios scanner serial capture', status: 'completed', priority: 'low', due: daysAgo(12), assignedTo: ownerId, deal: 'Helios — Plant operations CRM', done: true },
    { title: 'Wait on Harborview legal redlines', status: 'waiting', priority: 'medium', due: daysFromNow(6), assignedTo: ownerId, deal: 'Harborview — Guest recovery desk' },
    { title: 'Cancelled Oakridge onsite demo prep', status: 'cancelled', priority: 'low', due: daysAgo(4), assignedTo: teammateId, deal: 'Oakridge Clinics — Starter package' },
    { title: 'Call Oakridge practice administrator', status: 'todo', priority: 'medium', due: daysFromNow(1), assignedTo: teammateId, person: 'maya.ibrahim@oakridgeclinics.example' },
    { title: 'Nurture Redwood after budget cycle', status: 'todo', priority: 'low', due: daysFromNow(21), assignedTo: teammateId, person: 'leah.kim@redwoodanalytics.example' },
    { title: 'Collect Cloudspan SOC2 report', status: 'in_progress', priority: 'medium', due: daysFromNow(7), assignedTo: ownerId },
    { title: 'Update partner price book for BluePeak', status: 'todo', priority: 'low', due: daysFromNow(10), assignedTo: teammateId },
    { title: 'Overdue: Pinnacle exit interview notes', status: 'todo', priority: 'high', due: daysAgo(5), assignedTo: ownerId, deal: 'Pinnacle Insurance — Platform exit' },
  ];

  const created = [];
  for (const def of defs) {
    const deal = def.deal ? deals.find((d) => d.name === def.deal) : null;
    const person = def.person ? people.find((p) => p.email === def.person) : deal?.person;
    created.push(await Task.create({
      organizationId: orgId,
      title: def.title,
      description: def.title,
      status: def.status,
      priority: def.priority,
      dueDate: def.due,
      startDate: daysAgo(2),
      completedDate: def.done ? def.due : null,
      assignedTo: def.assignedTo,
      assignedBy: ownerId,
      relatedTo: deal
        ? { type: 'deal', id: deal.doc._id }
        : person
          ? { type: 'contact', id: person.doc._id }
          : { type: 'none' },
    }));
  }
  return created;
}

async function seedEvents(orgId, ownerId, teammateId, accounts) {
  const meeting = async (name, start, status, assignedTo, location, extra = {}) => Event.create({
    organizationId: orgId,
    eventName: name,
    eventType: extra.eventType || 'Meeting',
    status,
    statusCategory: status === 'Completed' ? 'DONE' : status === 'Cancelled' || status === 'No Show' ? 'CANCELLED' : 'OPEN',
    assignedTo,
    startDateTime: start,
    endDateTime: hoursFrom(start, extra.hours || 1),
    location,
    meetingMode: extra.meetingMode || 'Virtual',
    conferenceProvider: extra.conferenceProvider || 'zoom',
    relatedToId: extra.relatedToId || null,
    auditState: extra.auditState,
    auditorId: extra.auditorId || (extra.eventType && extra.eventType !== 'Meeting' && extra.eventType !== 'Field Sales Beat' ? assignedTo : undefined),
    reviewerId: extra.reviewerId,
    correctiveOwnerId: extra.correctiveOwnerId || (extra.eventType && extra.eventType !== 'Meeting' && extra.eventType !== 'Field Sales Beat' ? assignedTo : undefined),
    allowSelfReview: extra.allowSelfReview,
    createdBy: assignedTo,
    modifiedBy: assignedTo,
    createdTime: daysAgo(3),
    modifiedTime: new Date(),
    completedAt: status === 'Completed' ? start : null,
    cancelledAt: status === 'Cancelled' ? start : null,
  });

  const events = [];
  events.push(await meeting('Northwind QBR — Q4 outcomes', daysAgo(6), 'Completed', ownerId, 'Northwind HQ, San Francisco', { meetingMode: 'In-person', conferenceProvider: undefined }));
  events.push(await meeting('Meridian security deep-dive', daysFromNow(1), 'Scheduled', ownerId, 'Zoom', { hours: 1.5 }));
  events.push(await meeting('Cedar contract review', daysFromNow(2), 'Scheduled', teammateId, 'Microsoft Teams', { conferenceProvider: 'ms_teams' }));
  events.push(await meeting('Atlas proposal walkthrough', daysFromNow(3), 'Rescheduled', teammateId, 'Zoom'));
  events.push(await meeting('Lumen discovery workshop', daysFromNow(5), 'Scheduled', ownerId, 'Houston — Lumen Energy', { meetingMode: 'Hybrid', hours: 2 }));
  events.push(await meeting('Harborview cancelled demo', daysAgo(2), 'Cancelled', ownerId, 'Zoom'));
  events.push(await meeting('BrightPath renewal no-show', daysAgo(1), 'No Show', teammateId, 'Zoom'));
  events.push(await meeting('Internal — Northwind access review', daysAgo(10), 'Completed', ownerId, 'Arivu HQ', { eventType: 'Internal Audit', meetingMode: undefined, conferenceProvider: undefined, relatedToId: accounts.northwind._id, auditState: 'closed', auditorId: ownerId, correctiveOwnerId: teammateId }));
  events.push(await meeting('Internal — Helios change control', daysFromNow(4), 'Planned', ownerId, 'Portland plant', { eventType: 'Internal Audit', meetingMode: undefined, conferenceProvider: undefined, relatedToId: accounts.helios._id, auditState: 'Ready to start', auditorId: ownerId, correctiveOwnerId: teammateId }));
  events.push(await meeting('External — Cedar store audit', daysFromNow(8), 'Planned', teammateId, 'Seattle flagship', { eventType: 'External Audit — Single Org', meetingMode: undefined, conferenceProvider: undefined, relatedToId: accounts.cedar._id, auditState: 'checked_in', auditorId: teammateId, reviewerId: ownerId, correctiveOwnerId: ownerId }));
  events.push(await meeting('External — Harborview property beat', daysAgo(3), 'Completed', ownerId, 'Miami properties', { eventType: 'External Audit Beat', meetingMode: undefined, conferenceProvider: undefined, relatedToId: accounts.harborview._id, auditState: 'needs_review', auditorId: ownerId, correctiveOwnerId: teammateId }));
  events.push(await meeting('Field sales beat — Bay Area clinics', daysFromNow(6), 'Planned', teammateId, 'Oakridge Clinics', { eventType: 'Field Sales Beat', meetingMode: undefined, conferenceProvider: undefined, relatedToId: accounts.oakridge._id }));
  return events;
}

async function seedCases(orgId, ownerId, teammateId, accounts, people) {
  const defs = [
    { title: 'SSO login loop after IdP certificate rotation', status: 'New', priority: 'Critical', type: 'Support Ticket', channel: 'Email', email: 'noah.patel@northwindhealth.example', assignedTo: ownerId },
    { title: 'Quote PDF missing tax line for EU entity', status: 'Assigned', priority: 'High', type: 'Support Ticket', channel: 'Customer Portal', email: 'david.cho@meridiancapital.example', assignedTo: ownerId },
    { title: 'Warehouse scan gun disconnects on receiving dock', status: 'In Progress', priority: 'High', type: 'Warranty Claim', channel: 'Phone', email: 'jonah.blake@heliosmanufacturing.example', assignedTo: teammateId },
    { title: 'Campaign send paused — waiting on brand approval', status: 'Waiting for Customer', priority: 'Medium', type: 'Service Request', channel: 'Email', email: 'priya.shah@cedarpine.example', assignedTo: teammateId },
    { title: 'Need sandbox refresh before UAT', status: 'On Hold', priority: 'Low', type: 'Service Request', channel: 'Live Chat', email: 'hannah.brooks@atlasfreight.example', assignedTo: ownerId },
    { title: 'Invoice PDF shows previous logo', status: 'Resolved', priority: 'Medium', type: 'Complaint', channel: 'Email', email: 'lucia.fernandez@harborviewhotels.example', assignedTo: ownerId },
    { title: 'User provisioning delay after go-live', status: 'Closed', priority: 'High', type: 'Support Ticket', channel: 'Partner Portal', email: 'andre.williams@nimbusconsulting.example', assignedTo: ownerId },
    { title: 'Internal: duplicate people after import dry-run', status: 'In Progress', priority: 'Low', type: 'Internal Case', channel: 'Internal', email: 'owen.grant@brightpathlearning.example', assignedTo: teammateId },
    { title: 'Payment webhook retries exhausting', status: 'Assigned', priority: 'Critical', type: 'Support Ticket', channel: 'Email', email: 'caleb.nguyen@summitfoods.example', assignedTo: ownerId },
    { title: 'Portal users cannot download signed quote', status: 'Waiting for Customer', priority: 'Medium', type: 'Support Ticket', channel: 'Customer Portal', email: 'isabel.morales@northwindhealth.example', assignedTo: teammateId },
  ];

  const created = [];
  for (let i = 0; i < defs.length; i += 1) {
    const def = defs[i];
    const person = people.find((p) => p.email === def.email);
    created.push(await Case.create({
      organizationId: orgId,
      caseId: `CAS-2026-${String(1100 + i)}`,
      title: def.title,
      description: `${def.title}. Reported by ${person?.first} ${person?.last} at ${person?.account?.name || 'unknown account'}.`,
      caseType: def.type,
      priority: def.priority,
      status: def.status,
      contactId: person?.doc._id,
      organizationRefId: person?.account?._id,
      requesterEmail: def.email,
      assignedTo: def.assignedTo,
      channel: def.channel,
      caseNotes: def.title,
      currentSlaCycle: {
        cycleNo: 1,
        startedAt: daysAgo(2),
        status: ['On Hold', 'Waiting for Customer'].includes(def.status) ? 'paused' : ['Resolved', 'Closed'].includes(def.status) ? 'stopped' : 'running',
        responseTargetAt: daysFromNow(1),
        resolutionTargetAt: daysFromNow(3),
        policySnapshot: { label: def.priority === 'Critical' ? 'Premier' : 'Standard' },
      },
      createdBy: def.assignedTo,
      updatedBy: def.assignedTo,
    }));
  }
  return created;
}

async function seedForms(orgId, ownerId, teammateId, accounts) {
  const auditForm = await Form.create({
    organizationId: orgId,
    name: 'Store operations audit',
    description: 'Quarterly retail and hospitality control checklist.',
    formType: 'Audit',
    status: 'Active',
    visibility: 'Internal',
    assignedTo: ownerId,
    createdBy: ownerId,
    modifiedBy: ownerId,
    sections: [{
      sectionId: 'sec-ops',
      name: 'Operations',
      questions: [
        { questionId: 'q-access', questionText: 'Are user access reviews current?', type: 'Yes-No', mandatory: true },
        { questionId: 'q-score', questionText: 'Control effectiveness (1-5)', type: 'Rating', mandatory: true },
        { questionId: 'q-notes', questionText: 'Findings', type: 'Textarea', mandatory: false },
      ],
    }],
  });
  const survey = await Form.create({
    organizationId: orgId,
    name: 'Go-live satisfaction survey',
    description: 'Sent 14 days after implementation.',
    formType: 'Survey',
    status: 'Active',
    visibility: 'Public',
    assignedTo: teammateId,
    createdBy: ownerId,
    modifiedBy: ownerId,
    sections: [{
      sectionId: 'sec-csat',
      name: 'Satisfaction',
      questions: [
        { questionId: 'q-csat', questionText: 'How satisfied are you with go-live?', type: 'Rating', mandatory: true },
        { questionId: 'q-nps', questionText: 'Would you recommend Arivu?', type: 'Dropdown', options: ['Yes', 'Maybe', 'No'], mandatory: true },
      ],
    }],
  });
  await Form.create({
    organizationId: orgId,
    name: 'Partner onboarding feedback',
    description: 'Draft feedback form for BluePeak onboarding.',
    formType: 'Feedback',
    status: 'Draft',
    visibility: 'Partner',
    assignedTo: teammateId,
    createdBy: ownerId,
    modifiedBy: ownerId,
    sections: [{
      sectionId: 'sec-fb',
      name: 'Feedback',
      questions: [{ questionId: 'q-fb', questionText: 'What should we improve?', type: 'Textarea', mandatory: false }],
    }],
  });
  await Form.create({
    organizationId: orgId,
    name: 'FY25 archived audit',
    description: 'Prior-year audit form retained for history.',
    formType: 'Audit',
    status: 'Archived',
    visibility: 'Internal',
    assignedTo: ownerId,
    createdBy: ownerId,
    modifiedBy: ownerId,
    sections: [{
      sectionId: 'sec-old',
      name: 'Legacy',
      questions: [{ questionId: 'q-old', questionText: 'Legacy check', type: 'Yes-No', mandatory: false }],
    }],
  });

  const responses = [];
  const exec = [
    { form: auditForm, status: 'Not Started', account: accounts.cedar, answers: [] },
    { form: auditForm, status: 'In Progress', account: accounts.harborview, answers: [{ questionId: 'q-access', sectionId: 'sec-ops', answer: 'Yes' }] },
    { form: auditForm, status: 'Submitted', account: accounts.northwind, answers: [{ questionId: 'q-access', sectionId: 'sec-ops', answer: 'Yes' }, { questionId: 'q-score', sectionId: 'sec-ops', answer: 4 }, { questionId: 'q-notes', sectionId: 'sec-ops', answer: 'Access review completed 12 Dec. Two dormant admin accounts disabled.' }] },
    { form: survey, status: 'Submitted', account: accounts.helios, answers: [{ questionId: 'q-csat', sectionId: 'sec-csat', answer: 5 }, { questionId: 'q-nps', sectionId: 'sec-csat', answer: 'Yes' }] },
    { form: survey, status: 'In Progress', account: accounts.meridian, answers: [{ questionId: 'q-csat', sectionId: 'sec-csat', answer: 4 }] },
  ];
  for (const row of exec) {
    responses.push(await FormResponse.create({
      organizationId: orgId,
      formId: row.form._id,
      submittedBy: ownerId,
      submittedAt: row.status === 'Submitted' ? daysAgo(2) : null,
      executionStatus: row.status,
      linkedTo: { type: 'Organization', id: row.account._id },
      responseDetails: row.answers,
    }));
  }
  return { forms: 4, responses: responses.length };
}

async function seedDocuments(orgId, ownerId, teammateId) {
  const defs = [
    { title: 'Northwind statement of work', type: 'generated_document', status: 'published', assignedTo: ownerId },
    { title: 'Helios implementation plan', type: 'rich_document', status: 'approved', assignedTo: ownerId },
    { title: 'Meridian security pack', type: 'file', status: 'pending_review', assignedTo: ownerId },
    { title: 'Cedar redline notes', type: 'meeting_notes', status: 'draft', assignedTo: teammateId },
    { title: 'Premier support runbook', type: 'sop', status: 'published', assignedTo: ownerId },
    { title: 'Q4 pipeline playbook', type: 'playbook', status: 'published', assignedTo: teammateId },
    { title: 'Legacy price sheet 2024', type: 'file', status: 'archived', assignedTo: ownerId },
    { title: 'Partner onboarding checklist', type: 'checklist', status: 'draft', assignedTo: teammateId },
  ];
  for (let i = 0; i < defs.length; i += 1) {
    const def = defs[i];
    await Document.create({
      organizationId: orgId,
      documentNumber: await nextNumber(orgId, 'documents', `DOC-${String(i + 1).padStart(4, '0')}`),
      title: def.title,
      description: `${def.title} for Arivu Systems customer operations.`,
      documentType: def.type,
      status: def.status,
      assignedTo: def.assignedTo,
      createdBy: def.assignedTo,
      modifiedBy: def.assignedTo,
      tags: ['company-seed'],
    });
  }
  return defs.length;
}

async function seedMarketing(orgId, ownerId, people) {
  const contacts = people.filter((p) => p.role === 'Contact' && p.contact === 'Active');
  const audience = await MarketingAudience.create({
    organizationId: orgId,
    name: 'Active customers — product updates',
    description: 'Primary contacts at active customer accounts',
    type: 'static',
    members: contacts.map((p) => ({ personId: p.doc._id, email: p.email, name: `${p.first} ${p.last}`, source: 'people' })),
    memberCount: contacts.length,
    createdByUserId: ownerId,
  });
  const leads = people.filter((p) => p.role === 'Lead');
  const leadAudience = await MarketingAudience.create({
    organizationId: orgId,
    name: 'Open leads — nurture',
    description: 'Leads still in nurture or re-engage',
    type: 'static',
    members: leads.map((p) => ({ personId: p.doc._id, email: p.email, name: `${p.first} ${p.last}`, source: 'people' })),
    memberCount: leads.length,
    createdByUserId: ownerId,
  });
  await MarketingSegment.create({
    organizationId: orgId,
    name: 'Healthcare contacts',
    description: 'People linked to healthcare accounts',
    primaryEntity: { appKey: 'sales', moduleKey: 'people' },
    filterQuery: { industry: 'Healthcare' },
    explainSummary: 'Contacts at healthcare organizations',
    memberCount: people.filter((p) => p.account?.industry === 'Healthcare').length,
    lastRefreshedAt: new Date(),
    createdByUserId: ownerId,
  });
  await MarketingSegment.create({
    organizationId: orgId,
    name: 'Gold tier customers',
    description: 'People at Gold customer accounts',
    primaryEntity: { appKey: 'sales', moduleKey: 'organizations' },
    filterQuery: { customerTier: 'Gold' },
    explainSummary: 'Gold-tier customer organizations',
    memberCount: 3,
    lastRefreshedAt: new Date(),
    createdByUserId: ownerId,
  });

  const campaignDefs = [
    { name: 'December product release notes', status: 'draft', subject: 'What shipped in Arivu this month', audience },
    { name: 'FY27 renewal reminder', status: 'scheduled', subject: 'Your Arivu renewal window is open', audience, scheduledAt: daysFromNow(4) },
    { name: 'Helpdesk automation webinar invite', status: 'running', subject: 'Live: SLA playbooks that actually hold', audience },
    { name: 'Paused — holiday send hold', status: 'paused', subject: 'Year-end office hours', audience },
    { name: 'Q3 customer newsletter', status: 'completed', subject: 'Northwind, Helios, and what we learned', audience, stats: { totalRecipients: 18, delivered: 17, uniqueOpens: 11, uniqueClicks: 4, openRate: 64.7, clickRate: 23.5 } },
    { name: 'Cancelled partner summit blast', status: 'cancelled', subject: 'Save the date: partner summit', audience: leadAudience },
    { name: 'Archived launch announcement', status: 'archived', subject: 'Arivu Inventory is live', audience },
    { name: 'Failed bounce recovery send', status: 'failed', subject: 'Action needed on your workspace', audience: leadAudience, stats: { totalRecipients: 6, failed: 6, sendError: 'AMDS rejected unverified from-domain' } },
  ];

  for (const def of campaignDefs) {
    await Campaign.create({
      organizationId: orgId,
      name: def.name,
      subject: def.subject,
      bodyHtml: `<p>${def.subject}</p><p>Arivu Systems customer communications.</p>`,
      bodyText: def.subject,
      fromEmail: 'hello@arivusystems.com',
      fromName: 'Arivu Systems',
      status: def.status,
      audienceId: def.audience._id,
      scheduledAt: def.scheduledAt || null,
      stats: def.stats || {},
      createdByUserId: ownerId,
      approvalStatus: def.status === 'draft' ? 'none' : 'approved',
    });
  }
  return campaignDefs.length;
}

async function seedInventory(orgId, ownerId, teammateId, accounts, people, catalog) {
  const main = await InventoryLocation.create({
    organizationId: orgId,
    locationCode: 'MAIN',
    name: 'Main Warehouse',
    locationType: 'warehouse',
    status: 'active',
    isDefault: true,
    systemGenerated: true,
    createdBy: ownerId,
  });
  const bengaluru = await InventoryLocation.create({
    organizationId: orgId,
    locationCode: 'BLR-WH',
    name: 'Bengaluru Fulfillment',
    locationType: 'warehouse',
    status: 'active',
    createdBy: ownerId,
  });
  const transit = await InventoryLocation.create({
    organizationId: orgId,
    locationCode: 'TRANSIT',
    name: 'In Transit',
    locationType: 'transit',
    status: 'active',
    createdBy: ownerId,
  });
  await InventoryLocation.create({
    organizationId: orgId,
    locationCode: 'QA-HOLD',
    name: 'Quarantine Cage',
    locationType: 'quarantine',
    status: 'inactive',
    createdBy: ownerId,
  });

  const stockItems = ['ARV-KIT-AUDIT', 'ARV-KIT-SCAN', 'ARV-PRINT-PACK'];
  for (const code of stockItems) {
    const cat = catalog[code];
    await ItemInventory.create({
      organizationId: orgId,
      variantId: cat.variant._id,
      itemId: cat.item._id,
      inventoryLocationId: main.inventoryLocationId,
      onHand: code === 'ARV-KIT-SCAN' ? 18 : 40,
      reserved: code === 'ARV-KIT-SCAN' ? 4 : 2,
      incoming: 10,
      safetyStock: 5,
      available: code === 'ARV-KIT-SCAN' ? 14 : 38,
      unitOfMeasure: cat.uom,
    });
    await ItemInventory.create({
      organizationId: orgId,
      variantId: cat.variant._id,
      itemId: cat.item._id,
      inventoryLocationId: bengaluru.inventoryLocationId,
      onHand: 12,
      reserved: 0,
      incoming: 0,
      safetyStock: 3,
      available: 12,
      unitOfMeasure: cat.uom,
    });
  }

  const vendor = accounts.cloudspan;
  const vendorContact = people.find((p) => p.email === 'greg.hollis@cloudspan.example');
  const poStatuses = ['draft', 'pending_approval', 'approved', 'ordered', 'partially_received', 'fully_received', 'closed', 'cancelled'];
  const scan = catalog['ARV-KIT-SCAN'];
  for (let i = 0; i < poStatuses.length; i += 1) {
    const status = poStatuses[i];
    const qty = 10;
    const received = status === 'partially_received' ? 4 : ['fully_received', 'closed'].includes(status) ? 10 : 0;
    const po = await PurchaseOrder.create({
      organizationId: orgId,
      poNumber: `PO-${String(i + 1).padStart(4, '0')}`,
      subject: `Scan gun replenishment — ${status.replace(/_/g, ' ')}`,
      vendorId: vendor._id,
      vendorContactId: vendorContact?.doc._id,
      status,
      buyerId: ownerId,
      deliveryWarehouseId: main._id,
      deliveryMethod: 'courier',
      currency: 'USD',
      expectedDeliveryDate: daysFromNow(10 - i),
      subtotal: scan.price * qty,
      grandTotal: scan.price * qty,
      createdBy: ownerId,
      notes: 'Replenish serialized scanners for Helios and Summit deployments.',
    });
    await PurchaseOrderLine.create({
      organizationId: orgId,
      purchaseOrderId: po._id,
      variantId: scan.variant._id,
      skuSnapshot: scan.code,
      itemNameSnapshot: scan.name,
      quantityOrdered: qty,
      quantityReceived: received,
      quantityPending: qty - received,
      unitOfMeasure: scan.uom,
      unitPrice: scan.item.cost_price,
      lineSubtotal: scan.item.cost_price * qty,
      lineTotal: scan.item.cost_price * qty,
    });
  }

  await InventoryAdjustment.create({
    organizationId: orgId,
    inventoryLocationId: main.inventoryLocationId,
    reasonCode: 'opening_balance',
    status: 'posted',
    lines: [{ variantId: scan.variant._id, quantityDelta: 18, unitCostSnapshot: 210, notes: 'Opening count' }],
    postedAt: daysAgo(30),
    postedBy: ownerId,
    createdBy: ownerId,
    notes: 'FY26 opening balance',
  });
  await InventoryAdjustment.create({
    organizationId: orgId,
    inventoryLocationId: main.inventoryLocationId,
    reasonCode: 'damaged',
    status: 'draft',
    lines: [{ variantId: catalog['ARV-KIT-AUDIT'].variant._id, quantityDelta: -1, unitCostSnapshot: 510, notes: 'Cracked tablet on inbound' }],
    createdBy: teammateId,
    notes: 'Awaiting warehouse confirmation',
  });
  await InventoryAdjustment.create({
    organizationId: orgId,
    inventoryLocationId: bengaluru.inventoryLocationId,
    reasonCode: 'shrinkage',
    status: 'void',
    lines: [{ variantId: scan.variant._id, quantityDelta: -2, unitCostSnapshot: 210 }],
    createdBy: ownerId,
    notes: 'Voided after recount found the units',
  });

  await InventoryTransfer.create({
    organizationId: orgId,
    fromLocationId: main.inventoryLocationId,
    toLocationId: bengaluru.inventoryLocationId,
    status: 'draft',
    lines: [{ variantId: scan.variant._id, quantity: 3, unitCostSnapshot: 210 }],
    createdBy: ownerId,
    notes: 'Draft replenishment to Bengaluru',
  });
  await InventoryTransfer.create({
    organizationId: orgId,
    fromLocationId: main.inventoryLocationId,
    toLocationId: transit.inventoryLocationId,
    status: 'in_transit',
    lines: [{ variantId: catalog['ARV-KIT-AUDIT'].variant._id, quantity: 5, unitCostSnapshot: 510 }],
    shippedAt: daysAgo(1),
    createdBy: ownerId,
    notes: 'Kits moving to Lumen discovery',
  });
  await InventoryTransfer.create({
    organizationId: orgId,
    fromLocationId: bengaluru.inventoryLocationId,
    toLocationId: main.inventoryLocationId,
    status: 'posted',
    lines: [{ variantId: scan.variant._id, quantity: 2, unitCostSnapshot: 210 }],
    shippedAt: daysAgo(9),
    receivedAt: daysAgo(7),
    postedAt: daysAgo(7),
    postedBy: ownerId,
    createdBy: ownerId,
  });
  await InventoryTransfer.create({
    organizationId: orgId,
    fromLocationId: main.inventoryLocationId,
    toLocationId: bengaluru.inventoryLocationId,
    status: 'cancelled',
    lines: [{ variantId: catalog['ARV-PRINT-PACK'].variant._id, quantity: 6, unitCostSnapshot: 18 }],
    createdBy: teammateId,
    notes: 'Cancelled — print packs fulfilled from MAIN',
  });

  return { locations: 4, purchaseOrders: poStatuses.length };
}

async function seedContent(orgId, ownerId) {
  const articles = [
    { title: 'Reset a locked user session', status: 'published', visibility: 'public', type: 'knowledge_article', addon: 'articles', app: 'HELPDESK' },
    { title: 'Connect Google Workspace SSO', status: 'published', visibility: 'portal', type: 'knowledge_article', addon: 'articles', app: 'HELPDESK' },
    { title: 'Quote approval matrix', status: 'review', visibility: 'internal', type: 'knowledge_article', addon: 'articles', app: 'HELPDESK' },
    { title: 'Warehouse receiving checklist', status: 'draft', visibility: 'internal', type: 'knowledge_article', addon: 'articles', app: 'HELPDESK' },
    { title: 'Deprecated SMS gateway setup', status: 'archived', visibility: 'internal', type: 'knowledge_article', addon: 'articles', app: 'HELPDESK' },
    { title: 'How Northwind cut case handle time', status: 'published', visibility: 'public', type: 'blog_post', addon: 'blog', app: 'MARKETING' },
    { title: 'FY27 pipeline planning notes', status: 'draft', visibility: 'internal', type: 'blog_post', addon: 'blog', app: 'MARKETING' },
    { title: 'Scheduled: year-end support hours', status: 'scheduled', visibility: 'public', type: 'blog_post', addon: 'blog', app: 'MARKETING' },
  ];
  for (const article of articles) {
    const payload = {
      organizationId: orgId,
      addonKey: article.addon,
      appKey: article.app,
      contentType: article.type,
      title: article.title,
      slug: slugify(article.title),
      summary: article.title,
      status: article.status,
      visibility: article.visibility,
      authorId: ownerId,
      authorName: 'Arivu Admin',
      searchText: article.title,
    };
    payload.articleNumber = await nextNumber(orgId, 'articles', 'ART');
    payload.blogNumber = await nextNumber(orgId, 'blog', 'BLG');
    await ContentDocument.create(payload);
  }
  return articles.length;
}

async function withTenant(org, fn) {
  if (org.database?.name && org.database?.initialized) {
    const conn = await dbConnectionManager.getOrganizationConnection(org.database.name);
    if (conn.readyState !== 1) await conn.asPromise();
    return runWithTenantContext(
      { organizationId: org._id, connection: conn, databaseName: org.database.name },
      fn,
    );
  }
  return fn();
}

async function main() {
  const args = parseArgs(process.argv);
  await connectDb();
  const org = await resolveTenant(args.orgSlug);
  const { owner, teammate } = await resolveUsers(org._id);

  console.log(`Tenant: ${org.name} (${org.slug})`);
  console.log(`Owner: ${owner.email}; teammate: ${teammate.email}`);

  await withTenant(org, async () => {
    console.log('\nClearing module records...');
    const cleared = await clearModuleData(org._id);
    console.log(cleared);

    console.log('\nSeeding catalog...');
    const catalog = await seedCatalog(org._id, owner._id);
    console.log(`  items: ${Object.keys(catalog).length}`);

    console.log('Seeding organizations...');
    const accounts = await seedAccounts(owner._id, teammate._id);
    console.log(`  organizations: ${Object.keys(accounts).length}`);

    console.log('Seeding people...');
    const people = await seedPeople(org._id, owner._id, teammate._id, accounts);
    console.log(`  people: ${people.length}`);

    console.log('Seeding deals...');
    const deals = await seedDeals(org._id, owner._id, teammate._id, accounts, people, catalog);
    console.log(`  deals: ${deals.length}`);

    console.log('Seeding commercial documents...');
    const commercial = await seedCommercial(org._id, owner._id, teammate._id, accounts, people, deals, catalog);
    console.log(`  quotes: ${commercial.quotes.length}, sales orders: ${commercial.salesOrders.length}, invoices: ${commercial.invoices.length}, payments: ${commercial.payments.length}`);

    console.log('Seeding tasks, events, cases...');
    const tasks = await seedTasks(org._id, owner._id, teammate._id, deals, people);
    const events = await seedEvents(org._id, owner._id, teammate._id, accounts);
    const cases = await seedCases(org._id, owner._id, teammate._id, accounts, people);
    console.log(`  tasks: ${tasks.length}, events: ${events.length}, cases: ${cases.length}`);

    console.log('Seeding forms, documents, marketing, inventory, content...');
    const forms = await seedForms(org._id, owner._id, teammate._id, accounts);
    const documents = await seedDocuments(org._id, owner._id, teammate._id);
    const campaigns = await seedMarketing(org._id, owner._id, people);
    const inventory = await seedInventory(org._id, owner._id, teammate._id, accounts, people, catalog);
    const content = await seedContent(org._id, owner._id);
    console.log(`  forms: ${forms.forms}, responses: ${forms.responses}, documents: ${documents}, campaigns: ${campaigns}, POs: ${inventory.purchaseOrders}, articles/blog: ${content}`);
  });

  console.log('\nSeed complete.');
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
