export const validateStartLocation = (req, res, next) => {
    const { groupId, latitude, longitude, duration } = req.body || {}

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (typeof groupId !== 'string' || !uuidRegex.test(groupId)) {
        return res.status(400).json({
            message: 'Invalid group ID'
        })
    }

    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
        return res.status(400).json({
            message: 'Invalid latitude'
        })
    }

    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return res.status(400).json({
            message: 'Invalid longitude'
        })
    }

    if (!Number.isInteger(duration) || duration <= 0 || duration > 1440) {
        return res.status(400).json({
            message: 'Duration must be between 1 and 1440 minutes'
        })
    }

    next()
}

export const validateUpdateLocation = (req, res, next) => {
    const { groupId, latitude, longitude } = req.body || {}

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (typeof groupId !== 'string' || !uuidRegex.test(groupId)) {
        return res.status(400).json({
            message: 'Invalid group ID'
        })
    }

    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
        return res.status(400).json({
            message: 'Invalid latitude'
        })
    }

    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return res.status(400).json({
            message: 'Invalid longitude'
        })
    }

    next()
}

export const validateStopLocation = (req, res, next) => {
    const { groupId } = req.body || {}

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (typeof groupId !== 'string' || !uuidRegex.test(groupId)) {
        return res.status(400).json({
            message: 'Invalid group ID'
        })
    }

    next()
}

export const validateGetLocations = (req, res, next) => {
    const { groupId } = req.params

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (!uuidRegex.test(groupId)) {
        return res.status(400).json({
            message: 'Invalid group ID'
        })
    }

    next()
}