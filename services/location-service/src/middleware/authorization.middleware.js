import supabase from '../config/supabase.js'

export const authorizeGroupMember = async (req, res, next) => {
    try {
        const userId = req.user.id
        const { groupId } = req.body

        const { data, error } = await supabase
            .schema('group_service')
            .from('group_members')
            .select('id')
            .eq('user_id', userId)
            .eq('group_id', groupId)
            .limit(1)
            .maybeSingle()

        if (error) {
            throw error
        }

        if (!data) {
            return res.status(403).json({
                message: 'You are not a member of this group'
            })
        }

        next()

    } catch (error) {
        next(error)
    }
}