import {
    startLiveLocation,
    updateLiveLocation,
    stopLiveLocation,
    getGroupLiveLocations
} from '../services/location.service.js'

export const startLocation = async (req, res, next) => {
    try {
        const userId = req.user.id
        const { groupId, latitude, longitude, duration } = req.body

        const data = await startLiveLocation(
            userId,
            groupId,
            latitude,
            longitude,
            duration,
            { membershipId: req.membershipId }
        )

        res.status(200).json({
            message: 'Live location sharing started successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}

export const updateLocation = async (req, res, next) => {
    try {
        const userId = req.user.id
        const { groupId, latitude, longitude } = req.body

        const data = await updateLiveLocation(
            userId,
            groupId,
            latitude,
            longitude,
            { membershipId: req.membershipId }
        )

        if (!data) {
            return res.status(404).json({
                message: 'No active location sharing session found'
            })
        }

        res.status(200).json({
            message: 'Location updated successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}

export const stopLocation = async (req, res, next) => {
    try {
        const userId = req.user.id
        const { groupId } = req.body

        const data = await stopLiveLocation(userId, groupId)

        if (!data) {
            return res.status(404).json({
                message: 'No active location sharing session found'
            })
        }

        res.status(200).json({
            message: 'Location sharing stopped successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}

export const getLiveLocations = async (req, res, next) => {
    try {
        const { groupId } = req.params

        const data = await getGroupLiveLocations(groupId)

        res.status(200).json({
            message: 'Live locations retrieved successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}