import grpc from '@grpc/grpc-js'
import { checkMembership } from '../grpc/group.client.js'
import { isValidUuid, normalizeUuid } from '../utils/grpcUtils.js'

export const authorizeGroupMember = async (req, res, next) => {
    try {
        const userId = req.user?.id
        const token = req.token
        const groupId = req.params.groupId ?? req.body?.groupId

        if (!userId || !token) {
            return res.status(401).json({
                message: 'Authentication required'
            })
        }

        if (!groupId) {
            return res.status(400).json({
                message: 'Group ID is required'
            })
        }

        // Forward the authenticated user's JWT and request ID to Group Service
        const response = await checkMembership(
            groupId,
            userId,
            token,
            { requestId: req.requestId }
        )

        if (response?.is_member !== true) {
            return res.status(403).json({
                message: 'You are not a member of this group'
            })
        }

        const membershipId = isValidUuid(response.membership_id)
            ? normalizeUuid(response.membership_id)
            : null
        const enforceGeneration =
            (process.env.LOCATION_ENFORCE_MEMBERSHIP_GENERATION ?? '').trim().toLowerCase() === 'true'
        if (enforceGeneration && !membershipId) {
            return res.status(503).json({
                message: 'Membership generation verification unavailable'
            })
        }

        req.groupRole = response.role
        req.membershipId = membershipId

        next()

    } catch (error) {
        const grpcCode = error?.details?.grpcCode ?? error?.code
        console.error('Group gRPC error:', grpcCode)

        if (grpcCode === grpc.status.UNAVAILABLE || error?.statusCode === 503) {
            return res.status(503).json({
                message: 'Group Service is unavailable'
            })
        }

        if (grpcCode === grpc.status.DEADLINE_EXCEEDED || error?.statusCode === 504) {
            return res.status(504).json({
                message: 'Group Service request timed out'
            })
        }

        return res.status(502).json({
            message: 'Unable to verify group membership'
        })
    }
}
