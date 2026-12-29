const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PIN_LABEL_LENGTH = 100
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/

export const validateCreatePin = (req, res, next) => {
    const { groupId, latitude, longitude, label } = req.body || {}

    if (typeof groupId !== 'string' || !UUID_REGEX.test(groupId.trim())) {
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

    const trimmedLabel = label.trim()
    if (trimmedLabel.length > MAX_PIN_LABEL_LENGTH || CONTROL_CHAR_REGEX.test(trimmedLabel)) {
        return res.status(400).json({
            message: `Location label must be 1-${MAX_PIN_LABEL_LENGTH} printable characters`
        })
    }

    req.body.groupId = groupId.trim()
    req.body.label = trimmedLabel

    next()
}

export const validateDeletePin = (req, res, next) => {
    const { id } = req.params

    if (typeof id !== 'string' || !UUID_REGEX.test(id.trim())) {
        return res.status(400).json({
            message: 'Invalid pin ID'
        })
    }

    next()
}
