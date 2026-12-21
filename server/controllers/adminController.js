const People = require('../models/People');
const Organization = require('../models/Organization');
const { logRecordActivity, getRecordActivityLogs } = require('../utils/recordActivityLogger');
const { flattenPeopleForResponse } = require('./peopleController');
const {
  PEOPLE_SALES_ROLE_AGG_REF,
  getPeopleFieldQueryPath,
} = require('../utils/peopleFieldRegistry');

// @desc    Get all contacts across all organizations (Admin only)
// @route   GET /api/admin/contacts/all
// @access  Private (Admin/Owner only)
const getAllContactsAcrossOrgs = async (req, res) => {
    try {
        // Get pagination params
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;
        
        // Build query
        const query = {};
        
        // Search functionality
        if (req.query.search) {
            const searchRegex = new RegExp(req.query.search, 'i');
            query.$or = [
                { first_name: searchRegex },
                { last_name: searchRegex },
                { email: searchRegex },
                { company: searchRegex }
            ];
        }
        
        // Filters (participations.SALES is source of truth)
        if (req.query.lifecycle_stage) {
            query[getPeopleFieldQueryPath('sales_type')] =
              req.query.lifecycle_stage === 'Lead' ? 'Lead' : 'Contact';
        }
        if (req.query.status) {
            query['participations.SALES.contact_status'] = req.query.status;
        }
        
        // Sorting
        const sortBy = req.query.sortBy || 'createdAt';
        const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
        const sort = { [sortBy]: sortOrder };
        
        // Execute query with organization populated
        const contacts = await People.find(query)
            .populate('organization', 'name industry email website')
            .populate('assignedTo', 'firstName lastName email avatar')
            .populate('createdBy', 'firstName lastName email avatar username')
            .sort(sort)
            .limit(limit)
            .skip(skip);
        
        const total = await People.countDocuments(query);
        
        // Get statistics across all organizations (participations.SALES.role)
        const stats = await People.aggregate([
            {
                $group: {
                    _id: null,
                    totalContacts: { $sum: 1 },
                    leadContacts: { $sum: { $cond: [{ $eq: [PEOPLE_SALES_ROLE_AGG_REF, 'Lead'] }, 1, 0] } },
                    customerContacts: { $sum: { $cond: [{ $eq: [PEOPLE_SALES_ROLE_AGG_REF, 'Contact'] }, 1, 0] } }
                }
            }
        ]);
        
        // Get count by organization
        const orgStats = await People.aggregate([
            {
                $group: {
                    _id: '$organizationId',
                    count: { $sum: 1 }
                }
            },
            {
                $lookup: {
                    from: 'organizations',
                    localField: '_id',
                    foreignField: '_id',
                    as: 'organization'
                }
            },
            {
                $unwind: '$organization'
            },
            {
                $project: {
                    organizationName: '$organization.name',
                    count: 1
                }
            },
            { $sort: { count: -1 } },
            { $limit: 10 }
        ]);
        
        // Flatten for API contract: type, lead_status, contact_status from participations.SALES
        const flattenedContacts = contacts.map(c => flattenPeopleForResponse(c));

        res.status(200).json({
            success: true,
            data: flattenedContacts,
            pagination: {
                currentPage: page,
                limit,
                totalContacts: total,
                totalPages: Math.ceil(total / limit)
            },
            statistics: stats[0] || {
                totalContacts: 0,
                leadContacts: 0,
                customerContacts: 0,
                qualifiedContacts: 0
            },
            organizationStats: orgStats
        });
    } catch (error) {
        console.error('Get all contacts error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching contacts',
            error: error.message
        });
    }
};

// @desc    Get all organizations (Admin only)
// @route   GET /api/admin/organizations/all
// @access  Private (Admin/Owner only)
const getAllOrganizations = async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;
        
        const query = {};
        const andConditions = [];
        
        // Search
        if (req.query.search) {
            const searchRegex = new RegExp(req.query.search, 'i');
            andConditions.push({
                $or: [
                    { name: searchRegex },
                    { industry: searchRegex }
                ]
            });
        }
        
        // Filter by industry
        if (req.query.industry) {
            query.industry = req.query.industry;
        }
        
        // Filter by subscription tier
        if (req.query.tier) {
            query['subscription.tier'] = req.query.tier;
        }
        
        // Filter by status
        if (req.query.status) {
            query.isActive = req.query.status === 'active';
        }
        
        // CRITICAL: Filter by tenant organizationId to prevent data leakage
        // Even admin endpoints should respect tenant isolation unless explicitly
        // marked as platform admin (which would require a different permission check)
        if (req.user?.organizationId) {
            // Get all users from this tenant organization
            const User = require('../models/User');
            const tenantUserIds = await User.find({ organizationId: req.user.organizationId })
                .select('_id')
                .lean();
            const userIds = tenantUserIds.map(u => u._id);
            
            // Only show SALES organizations created by users from this tenant
            andConditions.push({
                $or: [
                    // SALES organizations created by tenant users
                    { 
                        isTenant: false,
                        createdBy: { $in: userIds }
                    },
                    // Or tenant organizations that belong to this tenant
                    {
                        isTenant: true,
                        _id: req.user.organizationId
                    }
                ]
            });
        }
        
        // Show all organizations by default (both SALES and tenant)
        // Only filter out tenant organizations if explicitly requested
        // Note: You can add a query param ?excludeTenants=true to hide tenant orgs
        if (req.query.excludeTenants === 'true') {
            andConditions.push({
                $or: [
                    { isTenant: false },
                    { isTenant: { $exists: false } }
                ]
            });
        }
        
        // Combine all conditions
        if (andConditions.length > 0) {
            query.$and = andConditions;
        }
        
        // Sorting
        const sortBy = req.query.sortBy || 'createdAt';
        const sortOrder = req.query.sortOrder === 'desc' ? -1 : 1;
        const sort = { [sortBy]: sortOrder };
        
        // Note: Not using .lean() here to ensure populate() works correctly (matches People controller pattern)
        const organizations = await Organization.find(query)
            .populate('createdBy', 'firstName lastName email avatar username')
            .populate('assignedTo', 'firstName lastName email avatar username')
            .sort(sort)
            .limit(limit)
            .skip(skip);
        
        const total = await Organization.countDocuments(query);
        
        // Get contact counts for each organization
        const orgsWithCounts = await Promise.all(
            organizations.map(async (org) => {
                // For V2 records, use legacyOrganizationId to count contacts if available
                // Otherwise use the _id directly
                const orgIdForContacts = org.legacyOrganizationId || org._id;
                const contactCount = await People.countDocuments({ organizationId: orgIdForContacts });
                
                // Convert Mongoose document to plain object with populated fields preserved
                // Use .toObject({ virtuals: true }) to ensure populated fields are included
                const orgObj = org.toObject ? org.toObject({ virtuals: true }) : org;
                
                // Debug: Log assignedTo to verify populate is working
                if (orgObj.assignedTo) {
                    console.log(`[DEBUG] Organization ${orgObj.name}: assignedTo populated:`, {
                        type: typeof orgObj.assignedTo,
                        isObject: typeof orgObj.assignedTo === 'object' && orgObj.assignedTo !== null && !Array.isArray(orgObj.assignedTo),
                        hasFirstName: !!orgObj.assignedTo?.firstName,
                        hasId: !!orgObj.assignedTo?._id,
                        keys: orgObj.assignedTo ? Object.keys(orgObj.assignedTo) : []
                    });
                } else {
                    console.log(`[DEBUG] Organization ${orgObj.name}: assignedTo is ${orgObj.assignedTo === null ? 'null' : 'undefined'}`);
                }
                
                // Ensure populated fields are properly included in response
                // If assignedTo is still an ObjectId string, that means populate didn't work
                const responseObj = {
                    ...orgObj,
                    contactCount
                };
                
                // Explicitly include populated fields (they should already be there, but ensure it)
                if (orgObj.createdBy && typeof orgObj.createdBy === 'object') {
                    responseObj.createdBy = orgObj.createdBy;
                }
                if (orgObj.assignedTo && typeof orgObj.assignedTo === 'object') {
                    responseObj.assignedTo = orgObj.assignedTo;
                }
                
                return responseObj;
            })
        );
        
        res.status(200).json({
            success: true,
            data: orgsWithCounts,
            pagination: {
                currentPage: page,
                limit,
                totalOrganizations: total,
                totalPages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        console.error('Get all organizations error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching organizations',
            error: error.message
        });
    }
};

// @desc    Get single contact by ID (Admin only - no org isolation)
// @route   GET /api/admin/contacts/:id
// @access  Private (Admin/Owner only)
const getContactById = async (req, res) => {
    try {
        const contact = await People.findById(req.params.id)
            .populate('organization', 'name industry status email phone website')
            .populate('assignedTo', 'firstName lastName email')
            .populate('createdBy', 'firstName lastName email avatar username');
        
        if (!contact) {
            return res.status(404).json({
                success: false,
                message: 'Contact not found'
            });
        }

        // Fetch related deals
        const Deal = require('../models/Deal');
        const deals = await Deal.find({ 
            contactId: req.params.id
        })
        .select('name amount stage expectedCloseDate probability priority')
        .sort({ createdAt: -1 })
        .limit(10);

        // Fetch related tasks
        const Task = require('../models/Task');
        const tasks = await Task.find({
            'relatedTo.type': 'contact',
            'relatedTo.id': req.params.id
        })
        .select('title status priority dueDate')
        .sort({ createdAt: -1 })
        .limit(10);
        
        res.status(200).json({
            success: true,
            data: {
                ...contact.toObject(),
                relatedDeals: deals,
                relatedTasks: tasks
            }
        });
    } catch (error) {
        console.error('Get contact by ID error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching contact',
            error: error.message
        });
    }
};

// @desc    Update contact by ID (Admin only)
// @route   PUT /api/admin/contacts/:id
// @access  Private (Admin/Owner only)
const updateContactById = async (req, res) => {
    try {
        const contact = await People.findByIdAndUpdate(
            req.params.id,
            req.body,
            { new: true, runValidators: true }
        );
        
        if (!contact) {
            return res.status(404).json({
                success: false,
                message: 'Contact not found'
            });
        }
        
        // Re-fetch with populated fields to ensure populate works correctly
        const populatedContact = await People.findById(contact._id)
            .populate('assignedTo', 'firstName lastName email avatar')
            .populate('lead_owner', 'firstName lastName email avatar username')
            .populate('organization', 'name')
            .populate('createdBy', 'firstName lastName email avatar username');
        
        res.status(200).json({
            success: true,
            message: 'Contact updated successfully',
            data: populatedContact
        });
    } catch (error) {
        console.error('Update contact by ID error:', error);
        res.status(500).json({
            success: false,
            message: 'Error updating contact',
            error: error.message
        });
    }
};

// @desc    Get single organization by ID (Admin only)
// @route   GET /api/admin/organizations/:id
// @access  Private (Admin/Owner only)
const getOrganizationById = async (req, res) => {
    try {
        // Try SALES organization first
        let organization = await Organization.findOne({ _id: req.params.id, isTenant: false })
            .populate('createdBy', 'firstName lastName email avatar username')
            .populate('assignedTo', 'firstName lastName email avatar username')
            .lean();
        
        // If not found, try tenant organization (fallback)
        if (!organization) {
            organization = await Organization.findById(req.params.id).lean();
        }
        
        if (!organization) {
            return res.status(404).json({
                success: false,
                message: 'Organization not found'
            });
        }
        
        // For V2 records, use legacyOrganizationId to count contacts if available
        // Otherwise use the _id directly
        const orgIdForContacts = organization.legacyOrganizationId || organization._id;
        
        // Get contact count (using People model, not Contact)
        const contactCount = await People.countDocuments({ organizationId: orgIdForContacts });
        
        // Get user count
        const User = require('../models/User');
        const userCount = await User.countDocuments({ organizationId: orgIdForContacts });
        
        // Get deals count (if deals module exists)
        let dealCount = 0;
        try {
            const Deal = require('../models/Deal');
            dealCount = await Deal.countDocuments({ organizationId: orgIdForContacts });
        } catch (err) {
            // Deal model might not exist yet
        }
        
        res.status(200).json({
            success: true,
            data: {
                ...organization,
                contactCount
            },
            stats: {
                contacts: contactCount,
                users: userCount,
                deals: dealCount
            }
        });
    } catch (error) {
        console.error('Get organization by ID error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching organization',
            error: error.message
        });
    }
};

// @desc    Update organization by ID (Admin only)
// @route   PUT /api/admin/organizations/:id
// @access  Private (Admin/Owner only)
const updateOrganizationById = async (req, res) => {
    try {
        // Try SALES organization first
        let organization = await Organization.findOneAndUpdate(
            { _id: req.params.id, isTenant: false },
            req.body,
            { new: true, runValidators: true }
        );
        
        if (!organization) {
            // Try tenant organization (fallback)
            organization = await Organization.findByIdAndUpdate(
                req.params.id,
                req.body,
                { new: true, runValidators: true }
            );
            
            if (!organization) {
                return res.status(404).json({
                    success: false,
                    message: 'Organization not found'
                });
            }
        }
        
        // Re-fetch with populated fields to ensure populate works correctly
        const populatedOrganization = await Organization.findById(organization._id)
            .populate('createdBy', 'firstName lastName email avatar username')
            .populate('assignedTo', 'firstName lastName email avatar username');
        
        res.status(200).json({
            success: true,
            message: 'Organization updated successfully',
            data: populatedOrganization
        });
    } catch (error) {
        console.error('Update organization by ID error:', error);
        res.status(500).json({
            success: false,
            message: 'Error updating organization',
            error: error.message
        });
    }
};

// @desc    Get activity logs for a contact (Admin only)
// @route   GET /api/admin/contacts/:id/activity-logs
// @access  Private (Admin/Owner only)
const getContactActivityLogs = async (req, res) => {
    try {
        const contact = await People.exists({ _id: req.params.id, organizationId: req.user.organizationId });
        
        if (!contact) {
            return res.status(404).json({
                success: false,
                message: 'Contact not found'
            });
        }
        
        const logs = (await getRecordActivityLogs({
            organizationId: req.user.organizationId,
            moduleKey: 'people',
            recordId: contact._id
        })).reverse();
        
        // Enrich logs with user information from userId
        const User = require('../models/User');
        const userIds = [...new Set(logs.map(log => log.userId).filter(id => id))];
        
        let usersMap = {};
        if (userIds.length > 0) {
            const users = await User.find({ _id: { $in: userIds } })
                .select('firstName lastName username email')
                .lean();
            
            usersMap = users.reduce((acc, user) => {
                acc[user._id.toString()] = user;
                return acc;
            }, {});
        }
        
        // Enrich logs with user information
        const enrichedLogs = logs.map(log => {
            const enrichedLog = { ...log.toObject ? log.toObject() : log };
            
            // If user field is an ObjectId string, try to resolve it from userId
            if (log.userId && usersMap[log.userId.toString()]) {
                const user = usersMap[log.userId.toString()];
                const firstName = user.firstName || '';
                const lastName = user.lastName || '';
                const fullName = `${firstName} ${lastName}`.trim();
                
                // If user field looks like an ObjectId (24 hex chars), replace it with username
                if (typeof enrichedLog.user === 'string' && /^[0-9a-fA-F]{24}$/.test(enrichedLog.user)) {
                    enrichedLog.user = fullName || user.username || user.email || 'Unknown User';
                } else if (!enrichedLog.user || enrichedLog.user === '') {
                    // If user field is empty, use the resolved user info
                    enrichedLog.user = fullName || user.username || user.email || 'Unknown User';
                }
            } else if (typeof enrichedLog.user === 'string' && /^[0-9a-fA-F]{24}$/.test(enrichedLog.user)) {
                // If user field is an ObjectId but we couldn't resolve it, use a fallback
                enrichedLog.user = 'Unknown User';
            }
            
            return enrichedLog;
        });
        
        res.status(200).json({
            success: true,
            data: enrichedLogs
        });
    } catch (error) {
        console.error('Get contact activity logs error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching activity logs',
            error: error.message
        });
    }
};

// @desc    Add activity log to a contact (Admin only)
// @route   POST /api/admin/contacts/:id/activity-logs
// @access  Private (Admin/Owner only)
const addContactActivityLog = async (req, res) => {
    try {
        const { user, action, details } = req.body;
        
        if (!user || !action) {
            return res.status(400).json({
                success: false,
                message: 'User and action are required'
            });
        }
        
        const contact = await People.exists({ _id: req.params.id, organizationId: req.user.organizationId });
        
        if (!contact) {
            return res.status(404).json({
                success: false,
                message: 'Contact not found'
            });
        }
        
        const timestamp = new Date();
        const logDetails = typeof details === 'string' ? { note: details } : details || null;
        const created = await logRecordActivity({
            organizationId: req.user.organizationId,
            moduleKey: 'people',
            recordId: contact._id,
            actorId: req.user?._id || null,
            actorName: user,
            action,
            details: logDetails,
            timestamp
        });
        const newLog = { _id: created?._id ?? null, user, userId: req.user?._id || null, action, details: logDetails, timestamp };
        
        res.status(200).json({
            success: true,
            data: newLog
        });
    } catch (error) {
        console.error('Add contact activity log error:', error);
        res.status(500).json({
            success: false,
            message: 'Error adding activity log',
            error: error.message
        });
    }
};

// @desc    Get activity logs for an organization (Admin only)
// @route   GET /api/admin/organizations/:id/activity-logs
// @access  Private (Admin/Owner only)
const getOrganizationActivityLogs = async (req, res) => {
    try {
        // Try SALES organization first
        const crmOrg = await Organization.exists({ _id: req.params.id, isTenant: false });
        let org = crmOrg;
        
        if (!org) {
            // Try tenant organization (fallback)
            org = await Organization.findById(req.params.id).select('activityLogs').lean();
        }
        
        if (!org) {
            return res.status(404).json({
                success: false,
                message: 'Organization not found'
            });
        }
        
        const logs = crmOrg
            ? (await getRecordActivityLogs({
                organizationId: req.user.organizationId,
                moduleKey: 'organizations',
                recordId: crmOrg._id
            })).reverse()
            : (org.activityLogs || []).sort((a, b) => 
                new Date(b.timestamp) - new Date(a.timestamp)
            );
        
        // Enrich logs with user information from userId
        const User = require('../models/User');
        const userIds = [...new Set(logs.map(log => log.userId).filter(id => id))];
        
        let usersMap = {};
        if (userIds.length > 0) {
            const users = await User.find({ _id: { $in: userIds } })
                .select('firstName lastName username email')
                .lean();
            
            usersMap = users.reduce((acc, user) => {
                acc[user._id.toString()] = user;
                return acc;
            }, {});
        }
        
        // Enrich logs with user information
        const enrichedLogs = logs.map(log => {
            const enrichedLog = { ...log };
            
            // If user field is an ObjectId string, try to resolve it from userId
            if (log.userId && usersMap[log.userId.toString()]) {
                const user = usersMap[log.userId.toString()];
                const firstName = user.firstName || '';
                const lastName = user.lastName || '';
                const fullName = `${firstName} ${lastName}`.trim();
                
                // If user field looks like an ObjectId (24 hex chars), replace it with username
                if (typeof enrichedLog.user === 'string' && /^[0-9a-fA-F]{24}$/.test(enrichedLog.user)) {
                    enrichedLog.user = fullName || user.username || user.email || 'Unknown User';
                } else if (!enrichedLog.user || enrichedLog.user === '') {
                    // If user field is empty, use the resolved user info
                    enrichedLog.user = fullName || user.username || user.email || 'Unknown User';
                }
            } else if (typeof enrichedLog.user === 'string' && /^[0-9a-fA-F]{24}$/.test(enrichedLog.user)) {
                // If user field is an ObjectId but we couldn't resolve it, use a fallback
                enrichedLog.user = 'Unknown User';
            }
            
            return enrichedLog;
        });
        
        res.status(200).json({
            success: true,
            data: enrichedLogs
        });
    } catch (error) {
        console.error('Get organization activity logs error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching activity logs',
            error: error.message
        });
    }
};

// @desc    Add activity log to an organization (Admin only)
// @route   POST /api/admin/organizations/:id/activity-logs
// @access  Private (Admin/Owner only)
const addOrganizationActivityLog = async (req, res) => {
    try {
        const { user, action, details } = req.body;
        
        if (!user || !action) {
            return res.status(400).json({
                success: false,
                message: 'User and action are required'
            });
        }
        
        // Try SALES organization first
        const crmOrg = await Organization.exists({ _id: req.params.id, isTenant: false });
        let newLog;
        
        if (crmOrg) {
            const timestamp = new Date();
            const logDetails = typeof details === 'string' ? { note: details } : details || null;
            const created = await logRecordActivity({
                organizationId: req.user.organizationId,
                moduleKey: 'organizations',
                recordId: crmOrg._id,
                actorId: req.user?._id || null,
                actorName: user,
                action,
                details: logDetails,
                timestamp
            });
            newLog = { _id: created?._id ?? null, user, userId: req.user?._id || null, action, details: logDetails, timestamp };
        } else {
            // Try tenant organization (fallback)
            const org = await Organization.findByIdAndUpdate(
                req.params.id,
                {
                    $push: {
                        activityLogs: {
                            user: user,
                            userId: req.user?._id || null,
                            action: action,
                            details: details || null,
                            timestamp: new Date()
                        }
                    }
                },
                { new: true, runValidators: true }
            );
            
            if (!org) {
                return res.status(404).json({
                    success: false,
                    message: 'Organization not found'
                });
            }
            
            newLog = org.activityLogs[org.activityLogs.length - 1];
        }
        
        res.status(200).json({
            success: true,
            data: newLog
        });
    } catch (error) {
        console.error('Add organization activity log error:', error);
        res.status(500).json({
            success: false,
            message: 'Error adding activity log',
            error: error.message
        });
    }
};

// @desc    Delete contact by ID (Admin only)
// @route   DELETE /api/admin/contacts/:id
// @access  Private (Admin/Owner only)
const deleteContactById = async (req, res) => {
    try {
        const contact = await People.findByIdAndDelete(req.params.id);
        
        if (!contact) {
            return res.status(404).json({
                success: false,
                message: 'Contact not found'
            });
        }
        
        res.status(200).json({
            success: true,
            message: 'Contact deleted successfully',
            data: contact._id
        });
    } catch (error) {
        console.error('Delete contact by ID error:', error);
        res.status(500).json({
            success: false,
            message: 'Error deleting contact',
            error: error.message
        });
    }
};

// @desc    Delete organization by ID (Admin only)
// @route   DELETE /api/admin/organizations/:id
// @access  Private (Admin/Owner only)
const deleteOrganizationById = async (req, res) => {
    try {
        // Try SALES organization first
        let org = await Organization.findOneAndDelete({ _id: req.params.id, isTenant: false });
        
        if (!org) {
            // Try tenant organization (fallback - but tenants shouldn't be deleted this way)
            org = await Organization.findByIdAndDelete(req.params.id);
        }
        
        if (!org) {
            return res.status(404).json({
                success: false,
                message: 'Organization not found'
            });
        }
        
        res.status(200).json({
            success: true,
            message: 'Organization deleted successfully',
            data: org._id
        });
    } catch (error) {
        console.error('Delete organization by ID error:', error);
        res.status(500).json({
            success: false,
            message: 'Error deleting organization',
            error: error.message
        });
    }
};

module.exports = {
    getAllContactsAcrossOrgs,
    getAllOrganizations,
    getContactById,
    updateContactById,
    deleteContactById,
    getContactActivityLogs,
    addContactActivityLog,
    getOrganizationById,
    updateOrganizationById,
    deleteOrganizationById,
    getOrganizationActivityLogs,
    addOrganizationActivityLog
};

