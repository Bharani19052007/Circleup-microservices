const errorHandler = (err, req, res, next) => {
    console.error('Error:', err.message)
    console.error('Error code:', err.code)

    if (res.headersSent) {
        return next(err)
    }

    res.status(500).json({
        message: 'Internal server error'
    })
}

export default errorHandler