import { startLiveLocation } from '../services/location.service.js'

export const startLocation = async (req, res, next) => {
    try {
        const userId = req.user.id

        const { groupId, latitude, longitude, duration } = req.body

        const data = await startLiveLocation(
            userId,
            groupId,
            latitude,
            longitude,
            duration
        )

        res.status(200).json({
            message: 'Live location sharing started successfully',
            data: data
        })

    } catch (error) {
        next(error)
    }
}