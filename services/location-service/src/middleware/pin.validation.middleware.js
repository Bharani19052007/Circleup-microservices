export const validateCreatePin = (req, res, next) => {
    const { groupId, latitude, longitude, label } = req.body || {}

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

    if (typeof label !== 'string' || !label.trim()) {
        return res.status(400).json({
            message: 'Location label is required'
        })
    }

    next()
}

export const validateDeletePin = (req, res, next) => {
    const { id } = req.params

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (!uuidRegex.test(id)) {
        return res.status(400).json({
            message: 'Invalid pin ID'
        })
    }

    next()
}